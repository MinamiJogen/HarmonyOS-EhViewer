import { MangaRegion } from './MangaRegions';

export function numberedSource(regions: MangaRegion[]): string {
  if (regions.length === 1) return regions[0].text;
  return regions.map((region: MangaRegion, index: number) =>
    '[' + (index + 1) + '] ' + region.text.trim().replace(/\s+/g, ' ')).join('\n');
}

export function parseMangaText(input: string, regions: MangaRegion[]): MangaRegion[] {
  const translations = new Map<number, string>();
  if (regions.length === 1) {
    translations.set(0, input.trim());
  } else {
    for (const raw of input.split(/\r\n?|\n/)) {
      const line = raw.trim();
      if (!line) continue;
      // Only a paired marker at the start of a line can select a balloon.
      const marker = line.match(/^(?:\[\s*[0-9０-９]+\s*\]|【\s*[0-9０-９]+\s*】|［\s*[0-9０-９]+\s*］)/);
      if (!marker) throw new Error('请保留每行开头的编号，如 [1] 译文');
      const digits = marker[0].slice(1, -1).replace(/[０-９]/g,
        (digit: string): string => String(digit.charCodeAt(0) - 0xff10));
      const index = Number(digits) - 1;
      const text = line.slice(marker[0].length).trim();
      if (index < 0 || index >= regions.length) throw new Error('编号超出范围，请按原文编号填写');
      if (translations.has(index)) throw new Error('编号重复，每个编号只能使用一次');
      if (/[\[【［]\s*[0-9０-９]+\s*[\]】］]/.test(text)) throw new Error('请将不同编号的译文分行填写');
      translations.set(index, text);
    }
  }

  const result: MangaRegion[] = [];
  for (let i = 0; i < regions.length; i++) {
    const source = regions[i];
    const text = translations.get(i);
    if (!text || text.replace(/\s+/g, ' ') === source.text.trim().replace(/\s+/g, ' ')) continue;
    result.push({ x: source.x, y: source.y, width: source.width, height: source.height, text });
  }
  if (!result.length) throw new Error('请填入至少一条与原文不同的译文');
  return result;
}
