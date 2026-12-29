import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/MangaText.ets', import.meta.url), 'utf8');
const { numberedSource, parseMangaText } = vm.runInNewContext(stripTypeScriptTypes(
  source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') + '\n;({ numberedSource, parseMangaText })'
));

const regions = Object.freeze(['Hello', 'See you', 'Hello'].map((text, index) =>
  Object.freeze({ x: 0.2 * index, y: 0.1, width: 0.1, height: 0.2, text })));

test('a single balloon uses the entire unnumbered translation, including line breaks', () => {
  const single = [regions[0]];
  assert.equal(numberedSource(single), 'Hello');
  const result = parseMangaText('  你好！\n第 2 天见。  ', single);
  assert.notEqual(result[0], single[0]);
  assert.deepEqual(structuredClone(result), [{ ...single[0], text: '你好！\n第 2 天见。' }]);
  assert.throws(() => parseMangaText(' Hello ', single), /至少一条/);
});

test('numbers map partial, reordered translations to the original geometry, even for identical source text', () => {
  assert.equal(numberedSource(regions), '[1] Hello\n[2] See you\n[3] Hello');
  const result = parseMangaText('  【３】第2次见面，18:00见。\r\n\r\n［ １ ］ 你好  ', regions);
  assert.deepEqual(structuredClone(result), [
    { ...regions[0], text: '你好' }, { ...regions[2], text: '第2次见面，18:00见。' }
  ]);
  assert.notEqual(result[0], regions[0]);
});

test('blank or unchanged translations leave the original page visible', () => {
  const result = parseMangaText('[1]  \n[2] See   you\n[3] 早安', regions);
  assert.deepEqual(structuredClone(result), [{ ...regions[2], text: '早安' }]);
  for (const text of ['', '[2] ', numberedSource(regions)]) {
    assert.throws(() => parseMangaText(text, regions), /至少一条/);
  }
});

test('ambiguous, missing, repeated or out-of-range numbers reject the whole edit', () => {
  for (const text of ['你好\n再见', '1. 你好', '[1】你好', '[1] 好\n再见', '[1] 好 [2] 走',
    '【1】好［２］走', '[1]\n【０１】好', '[0] 好', '[4] 好', '【-1】好']) {
    assert.throws(() => parseMangaText(text, regions), /编号/, text);
  }
});

const sheet = readFileSync(new URL('../entry/src/main/ets/reader/translation/MangaSystemSheet.ets', import.meta.url), 'utf8');
function systemSheet(getData) {
  const menu = sheet.slice(sheet.indexOf('function translationFirst'), sheet.indexOf('@Component'));
  const methods = sheet.slice(sheet.indexOf('  aboutToDisappear('), sheet.indexOf('  build()'));
  return vm.runInNewContext(stripTypeScriptTypes(`
    ${menu}
    class Sheet {
      revision = 0;
      text = '';
      error = '';
      ${methods}
    }
    ({ translationFirst, sheet: new Sheet() })
  `), {
    TextMenuItemId: { TRANSLATE: 'translate' },
    PasteButtonOnClickResult: { SUCCESS: 0 },
    pasteboard: { getSystemPasteboard: () => ({ getData }) }
  });
}

test('selection menu keeps native actions and only prioritizes translation if the system offers it', () => {
  const { translationFirst } = systemSheet();
  const item = name => ({ id: { equals: value => name === value } });
  const copy = item('copy'), selectAll = item('all'), translate = item('translate');
  const items = Object.freeze([copy, selectAll, translate]);
  assert.deepEqual(translationFirst(items), [translate, copy, selectAll]);
  assert.deepEqual(translationFirst([copy, selectAll]), [copy, selectAll]);
});

test('only an authorized PasteButton click reads the clipboard and invalid paste preserves the draft', async () => {
  const values = ['  第一行  ', ' ', 'a'.repeat(16001)];
  let reads = 0;
  const { sheet } = systemSheet(async () => {
    const value = values[reads++];
    return { getPrimaryText: () => value };
  });
  await sheet.paste(1);
  assert.equal(reads, 0);
  assert.match(sheet.error, /长按/);
  await sheet.paste(0);
  assert.equal(reads, 1);
  assert.equal(sheet.text, '第一行');
  assert.equal(sheet.error, '');
  for (let i = 1; i < values.length; i++) {
    await sheet.paste(0);
    assert.equal(sheet.text, '第一行');
    assert.match(sheet.error, /请粘贴/);
  }
});

test('late clipboard data cannot overwrite a newer paste or apply after closing the sheet', async () => {
  const requests = [];
  const { sheet } = systemSheet(() => new Promise(resolve => requests.push(resolve)));
  const earlier = sheet.paste(0);
  const newer = sheet.paste(0);
  requests[1]({ getPrimaryText: () => '新译文' });
  await newer;
  requests[0]({ getPrimaryText: () => '旧译文' });
  await earlier;
  assert.equal(sheet.text, '新译文');
  const last = sheet.paste(0);
  sheet.aboutToDisappear();
  requests[2]({ getPrimaryText: () => '迟到的译文' });
  await last;
  assert.equal(sheet.text, '新译文');
});
