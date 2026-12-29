import mangaMT from 'libmangamt.so';
import { recognizeMangaPage } from './MangaOcr';
import { MangaRegion } from './MangaRegions';
import { parseMangaText } from './MangaText';

export class MangaPage {
  index: number;
  generation: number;
  uri: string;
  regions: MangaRegion[];

  constructor(index: number = -1, generation: number = -1, uri: string = '', regions: MangaRegion[] = []) {
    this.index = index;
    this.generation = generation;
    this.uri = uri;
    this.regions = regions;
  }

  matches(index: number, generation: number, uri: string): boolean {
    return this.index === index && this.generation === generation && this.uri === uri && uri.length > 0;
  }
}

const MAX_BLOCKS: number = 32;

function translatedRegions(source: MangaRegion[], lines: string[], translations: string[]): MangaRegion[] {
  const result: MangaRegion[] = [];
  for (const box of source) {
    const i = lines.indexOf(box.text);
    if (i < 0) continue;
    const text = translations[i].trim();
    // Leave questionable output visible in the original instead of painting
    // an empty box, a truncated answer or generated control sequences.
    if (!/[\u3400-\u9fff]/.test(text) || text === box.text || text.length > Math.max(24, box.text.length * 3) ||
      /[\u0000-\u0008\uFFFD]|<｜hy_|(.{2,})\1{4}/.test(text)) continue;
    result.push({ x: box.x, y: box.y, width: box.width, height: box.height, text });
  }
  return result;
}

// Keep a single page in memory. A cancelled job owns the slot until the native
// call finishes, including during OCR where the SDK has no abort operation.
export class MangaSession {
  page: MangaPage = new MangaPage();
  source: MangaPage = new MangaPage();
  appliedText: string = '';
  visible: boolean = false;
  status: string = '';
  private serial: number = 0;
  private inferring: boolean = false;

  reset(): void {
    ++this.serial;
    if (this.status) this.status = '正在停止翻译';
    if (this.inferring) mangaMT.cancel();
    if (this.visible) this.visible = false;
    if (this.page.uri) this.page = new MangaPage();
    if (this.source.uri) this.source = new MangaPage();
    if (this.appliedText) this.appliedText = '';
  }

  applyText(source: MangaPage, text: string): void {
    if (!this.source.matches(source.index, source.generation, source.uri)) {
      throw new Error('页面已切换，请重新识别');
    }
    const regions = parseMangaText(text, this.source.regions);
    this.page = new MangaPage(source.index, source.generation, source.uri, regions);
    this.appliedText = text;
    this.visible = true;
  }

  async translate(index: number, generation: number, uri: string, model: string | undefined,
    stillCurrent: () => boolean): Promise<string> {
    if (this.status || !stillCurrent()) return '';
    const ticket = ++this.serial;
    const current = (): boolean => ticket === this.serial && stillCurrent();
    let timer = -1;
    this.status = '正在识别本页文字';
    try {
      const reuse = this.source.matches(index, generation, uri);
      const source = reuse ? this.source.regions : await recognizeMangaPage(uri);
      if (!current()) return '';
      if (source.length === 0) return '本页未识别到适合翻译的外文';
      // Without an explicitly imported model, stop at selectable text.
      // Only the user can invoke the OS translation item and return its result.
      if (!model) {
        if (!reuse) {
          this.source = new MangaPage(index, generation, uri, source);
          this.appliedText = '';
        }
        return '';
      }
      const lines: string[] = [];
      for (const region of source) {
        if (region.text.length <= 240 && !lines.includes(region.text)) lines.push(region.text);
        if (lines.length >= MAX_BLOCKS) break;
      }
      if (lines.length === 0) return '本页未识别到适合翻译的外文';
      this.status = '正在加载离线模型';
      this.inferring = true;
      timer = Number(setInterval(() => {
        if (current()) this.status = '离线翻译 ' + mangaMT.completed() + '/' + lines.length;
      }, 500));
      const answers = await mangaMT.translate(model, lines);
      if (!current()) return '';
      if (answers.length !== lines.length) return '译文数量不匹配，已保留原图';
      const regions = translatedRegions(source, lines, answers);
      if (!regions.length) return '未获得可用译文，已保留原图';
      this.page = new MangaPage(index, generation, uri, regions);
      this.visible = true;
      const skipped = source.length - regions.length;
      return skipped ? '已嵌字 ' + regions.length + ' 处，另 ' + skipped + ' 处保留原文' : '';
    } catch (error) {
      if (!current()) return '';
      return this.inferring ? '本地翻译失败，请检查模型与可用内存' : (error as Error).message;
    } finally {
      if (timer >= 0) clearInterval(timer);
      this.inferring = false;
      this.status = '';
    }
  }
}
