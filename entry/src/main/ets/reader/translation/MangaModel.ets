import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, hash, picker } from '@kit.CoreFileKit';

export class MangaModelInfo {
  readonly id: string;
  readonly title: string;
  readonly name: string;
  readonly bytes: number;
  readonly size: string;
  readonly sha256: string;
  readonly url: string;

  constructor(id: string, title: string, name: string, bytes: number, sha256: string, source: string) {
    this.id = id;
    this.title = title;
    this.name = name;
    this.bytes = bytes;
    this.size = bytes >= 1000000000 ? (bytes / 1000000000).toFixed(2) + ' GB' : Math.round(bytes / 1000000) + ' MB';
    this.sha256 = sha256;
    this.url = 'https://modelscope.cn/models/' + source + name;
  }
}

// Pin each repository revision, never an expiring CDN redirect. Only these
// filenames can reach the reader or the native translation engine.
export const MANGA_MODELS: MangaModelInfo[] = [
  new MangaModelInfo('plamo', 'PLaMo', 'plamo-3-translate-0.8b-Q4_K_M.gguf', 573126848,
    '70891ec70dc7ab4205745a38307867c2881b99239f20327927633abfe4bc9ec6',
    'pfnet/plamo-3-translate-0.8b-gguf/resolve/2782725b7f5b4deb44423be804521e9593ad5b01/'),
  new MangaModelInfo('hunyuan', '混元', 'HY-MT1.5-1.8B-Q4_K_M.gguf', 1133080512,
    '4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7',
    'Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49/')
];

export function mangaModelInfo(id: string): MangaModelInfo {
  const model = MANGA_MODELS.find((item: MangaModelInfo) => item.id === id);
  if (!model) throw new Error('不支持的翻译模型');
  return model;
}

const TEMP_SUFFIX: string = '.importing';
const CHOICE_FILE: string = '/manga-model-choice';
let modelBusy: boolean = false;

function validDir(dir: string): boolean {
  return dir.startsWith('/') && dir.length > 1 && !dir.split('/').includes('..') && !dir.includes('\0');
}

export function mangaModelPath(filesDir: string, id: string): string {
  if (!validDir(filesDir)) return '';
  const model = MANGA_MODELS.find((item: MangaModelInfo) => item.id === id);
  return model ? filesDir + '/' + model.name : '';
}

// Only a verified import or download is published under this name.
export function hasMangaModel(filesDir: string, id: string): boolean {
  const path = mangaModelPath(filesDir, id);
  if (!path) {
    return false;
  }
  try {
    const stat = fileIo.lstatSync(path);
    return stat.isFile() && stat.size === mangaModelInfo(id).bytes;
  } catch (error) {
    return false;
  }
}

function savedChoice(filesDir: string): string {
  try {
    const path = filesDir + CHOICE_FILE;
    return fileIo.accessSync(path) ? fileIo.readTextSync(path, { length: 32 }) : '';
  } catch (_) {
    return '';
  }
}

function firstInstalled(filesDir: string): string {
  const installed = MANGA_MODELS.find((model: MangaModelInfo) => hasMangaModel(filesDir, model.id));
  return installed ? installed.id : '';
}

export function selectedMangaModel(filesDir: string): string {
  if (!validDir(filesDir)) return '';
  const saved = savedChoice(filesDir);
  return saved && hasMangaModel(filesDir, saved) ? saved : firstInstalled(filesDir);
}

// Keep the tiny choice update atomic even if a background hash completes or
// the user makes another selection. No model bytes are read synchronously.
function saveChoice(filesDir: string, id: string): void {
  const path = filesDir + CHOICE_FILE;
  const temp = path + '.tmp';
  try {
    const file = fileIo.openSync(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      if (fileIo.writeSync(file.fd, id) !== id.length) throw new Error('无法写入翻译设置');
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(temp, path);
  } catch (_) {
    try {
      fileIo.unlinkSync(temp);
    } catch (_) {}
    throw new Error('无法保存翻译设置，请检查存储空间后重试');
  }
}

export async function selectMangaModel(filesDir: string, id: string): Promise<void> {
  if (!validDir(filesDir)) throw new Error('无法访问本地翻译模型目录');
  if (!hasMangaModel(filesDir, id)) throw new Error('请先下载或导入所选模型');
  saveChoice(filesDir, id);
}

export function beginModelChange(): void {
  if (modelBusy) {
    throw new Error('正在处理翻译模型，请稍后再试');
  }
  modelBusy = true;
}

export function endModelChange(): void {
  modelBusy = false;
}

export async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await fileIo.unlink(path);
  } catch (error) {
    if ((error as BusinessError).code !== 13900002) {
      throw new Error('无法清理本地翻译模型文件');
    }
  }
}

async function matchesHash(path: string, model: MangaModelInfo): Promise<boolean> {
  return (await hash.hash(path, 'sha256')).toLowerCase() === model.sha256;
}

// A downloaded model is already in the private directory. Publish by rename
// after checking the actual bytes on disk, without a second gigabyte copy.
export async function publishMangaModel(temporary: string, filesDir: string, id: string): Promise<boolean> {
  const path = mangaModelPath(filesDir, id);
  const model = mangaModelInfo(id);
  if (!path || (await fileIo.stat(temporary)).size !== model.bytes || !await matchesHash(temporary, model)) {
    return false;
  }
  if (hasMangaModel(filesDir, id) && await matchesHash(path, model)) {
    await unlinkIfPresent(temporary);
    return true;
  }
  // Preserve the model already in use when another finishes installing.
  const current = selectedMangaModel(filesDir);
  if (current && current !== id && savedChoice(filesDir) !== current) saveChoice(filesDir, current);
  await fileIo.rename(temporary, path);
  return true;
}

async function installModel(uri: string, filesDir: string, model: MangaModelInfo): Promise<boolean> {
  const path = mangaModelPath(filesDir, model.id);
  if (!path || !uri.startsWith('file://')) {
    throw new Error('无效的模型文件路径');
  }
  const temporary = path + TEMP_SUFFIX;
  // Reclaim any partial copy left if the app was terminated during an earlier import.
  await unlinkIfPresent(temporary);
  let published = false;
  try {
    const source = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
    try {
      const info = await fileIo.stat(source.fd);
      if (!info.isFile() || info.size !== model.bytes) {
        return false;
      }
      await fileIo.copyFile(source.fd, temporary);
    } finally {
      await fileIo.close(source);
    }
    published = await publishMangaModel(temporary, filesDir, model.id);
    return published;
  } finally {
    if (!published) {
      await unlinkIfPresent(temporary);
    }
  }
}

export async function importMangaModel(context: common.UIAbilityContext, id: string): Promise<boolean> {
  const model = mangaModelInfo(id);
  beginModelChange();
  try {
    let selection: string[];
    try {
      const options: picker.DocumentSelectOptions = { maxSelectNumber: 1, fileSuffixFilters: ['.gguf'] };
      selection = await new picker.DocumentViewPicker(context).select(options);
    } catch (error) {
      throw new Error('无法选择翻译模型文件，请重试');
    }
    if (selection.length === 0) {
      return false;
    }
    let valid: boolean;
    try {
      valid = await installModel(selection[0], context.filesDir, model);
    } catch (error) {
      throw new Error('导入翻译模型失败，请检查文件是否可读和设备剩余空间');
    }
    if (!valid) {
      throw new Error(`模型不匹配或文件损坏，请选择 ${model.name}`);
    }
    return true;
  } finally {
    endModelChange();
  }
}

export async function removeMangaModel(filesDir: string, id: string): Promise<void> {
  const path = mangaModelPath(filesDir, id);
  if (!path) {
    throw new Error('无法访问本地翻译模型目录');
  }
  beginModelChange();
  try {
    await unlinkIfPresent(path + TEMP_SUFFIX);
    await unlinkIfPresent(path);
    if (savedChoice(filesDir) === id) {
      const next = firstInstalled(filesDir);
      if (next) saveChoice(filesDir, next);
      else await unlinkIfPresent(filesDir + CHOICE_FILE);
    }
  } finally {
    endModelChange();
  }
}
