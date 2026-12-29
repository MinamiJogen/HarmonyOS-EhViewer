import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, hash, picker } from '@kit.CoreFileKit';

// tencent/HY-MT1.5-1.8B-GGUF, revision 265b2e615a7dc9b06c435dc878829ad99a512ba2.
export const MANGA_MODEL_NAME: string = 'HY-MT1.5-1.8B-Q4_K_M.gguf';
const MODEL_BYTES: number = 1133080512;
const MODEL_SHA256: string = '4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7';
const TEMP_SUFFIX: string = '.importing';
let modelBusy: boolean = false;

export function mangaModelPath(filesDir: string): string {
  if (!filesDir.startsWith('/') || filesDir.length <= 1 || filesDir.split('/').includes('..') || filesDir.includes('\0')) {
    return '';
  }
  return `${filesDir}/${MANGA_MODEL_NAME}`;
}

// Only the verified import is published under this name. Never hash 1 GB on the UI thread.
export function hasMangaModel(filesDir: string): boolean {
  const path = mangaModelPath(filesDir);
  if (!path) {
    return false;
  }
  try {
    const stat = fileIo.lstatSync(path);
    return stat.isFile() && stat.size === MODEL_BYTES;
  } catch (error) {
    return false;
  }
}

function beginModelChange(): void {
  if (modelBusy) {
    throw new Error('正在处理翻译模型，请稍后再试');
  }
  modelBusy = true;
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await fileIo.unlink(path);
  } catch (error) {
    if ((error as BusinessError).code !== 13900002) {
      throw new Error('无法清理本地翻译模型文件');
    }
  }
}

async function matchesHash(path: string): Promise<boolean> {
  return (await hash.hash(path, 'sha256')).toLowerCase() === MODEL_SHA256;
}

async function installModel(uri: string, filesDir: string): Promise<boolean> {
  const path = mangaModelPath(filesDir);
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
      if (!info.isFile() || info.size !== MODEL_BYTES) {
        return false;
      }
      await fileIo.copyFile(source.fd, temporary);
    } finally {
      await fileIo.close(source);
    }
    // Verify the bytes actually copied, even if the original changed during the copy.
    if ((await fileIo.stat(temporary)).size !== MODEL_BYTES || !await matchesHash(temporary)) {
      return false;
    }
    if (hasMangaModel(filesDir) && await matchesHash(path)) {
      return true;
    }
    await fileIo.rename(temporary, path);
    published = true;
    return true;
  } finally {
    if (!published) {
      await unlinkIfPresent(temporary);
    }
  }
}

export async function importMangaModel(context: common.UIAbilityContext): Promise<boolean> {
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
      valid = await installModel(selection[0], context.filesDir);
    } catch (error) {
      throw new Error('导入翻译模型失败，请检查文件是否可读和设备剩余空间');
    }
    if (!valid) {
      throw new Error(`模型不匹配或文件损坏，请选择 ${MANGA_MODEL_NAME}`);
    }
    return true;
  } finally {
    modelBusy = false;
  }
}

export async function removeMangaModel(filesDir: string): Promise<void> {
  const path = mangaModelPath(filesDir);
  if (!path) {
    throw new Error('无法访问本地翻译模型目录');
  }
  beginModelChange();
  try {
    await unlinkIfPresent(path + TEMP_SUFFIX);
    await unlinkIfPresent(path);
  } finally {
    modelBusy = false;
  }
}
