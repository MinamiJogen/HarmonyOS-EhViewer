import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const layout = read('components/PreviewLayout').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const gridSource = read('components/GalleryPreviewGrid');
const gridMethods = gridSource.slice(gridSource.indexOf('  private rememberSize('), gridSource.indexOf('  @Builder'));
const { previewRows, previewRowWidth, gap, Grid } = vm.runInNewContext(stripTypeScriptTypes(`
  ${layout}
  class Grid {
    measured = new Map();
    constructor(width) { this.initialWidth = width; }
    ${gridMethods}
  }
  ({ previewRows, previewRowWidth, gap: PREVIEW_GAP, Grid })
`));

function pages(pattern) {
  return Array.from(pattern, (type, i) => ({
    pageUrl: 'page/' + i, pageLabel: String(i + 1), thumbUrl: 'img/' + i,
    thumbOffsetX: 0, thumbOffsetY: 0,
    thumbWidth: ({ P: 90, L: 180, S: 128, '?': 0 })[type],
    thumbHeight: type === '?' ? 0 : 128
  }));
}

const pack = (items, width, sizes = new Map()) => Array.from(previewRows(items, width, sizes));
const spans = rows => rows.map(row => Array.from(row.cells, c => c.span));

test('landscapes reserve two units and portraits and squares reserve one', () => {
  assert.deepEqual(spans(pack(pages('PL'), 350)), [[1, 2]]);
  assert.deepEqual(spans(pack(pages('LSP'), 424)), [[2, 1, 1]]);
  assert.deepEqual(spans(pack(pages('LL'), 350)), [[2, 2]]);
  assert.deepEqual(spans(pack(pages('PLP'), 350)), [[1, 2], [1]]);
  assert.deepEqual(spans(pack(pages('PPPPPPP'), 350)), [[1, 1, 1], [1, 1, 1], [1]]);
});

test('a short last line leaves space on the right and never borrows from the previous line', () => {
  const grid = new Grid(350);
  const full = pack(pages('PPPPPP'), 350);
  for (const suffix of ['P', 'PP', 'L']) {
    const rows = pack(pages('PPPPPP' + suffix), 350);
    assert.deepEqual(rows.slice(0, 2).map(r => r.key), full.map(r => r.key));
    const last = rows.at(-1);
    assert.ok(Math.abs(grid.rowHeight(last) - grid.rowHeight(full[1])) < 1e-6);
    const unit = (350 - gap * 2) / 3;
    const expected = suffix === 'P' ? unit : 2 * unit + (suffix === 'PP' ? gap : 0);
    assert.ok(Math.abs(previewRowWidth(last, 350) - expected) < 1e-6);
  }
  assert.match(gridSource, /\.width\(previewRowWidth\(row, this\.contentWidth \|\| this\.initialWidth\)\)/);
  assert.match(gridSource, /\.alignItems\(HorizontalAlign\.Start\)/);
});

test('a single landscape keeps its size after a row that exceeded the target by one unit', () => {
  const [full, tail] = pack(pages('LLL'), 350);
  const grid = new Grid(350);
  assert.equal(previewRowWidth(tail, 350), 171);
  assert.equal(grid.rowHeight(tail), grid.rowHeight(full));
  grid.contentWidth = 368;
  assert.equal(pack(pages('LLL'), 368)[1].key, tail.key);
  assert.equal(previewRowWidth(tail, 368), 180);
  assert.equal(grid.rowHeight(tail), grid.rowHeight(full));
});

test('sparse galleries and narrow rows use the standard slot width even without a full row', () => {
  const [phone] = pack(pages('P'), 350);
  const [tablet] = pack(pages('P'), 1200);
  assert.notEqual(phone.key, tablet.key);
  assert.equal(previewRowWidth(phone, 350), (350 - 16) / 3);
  assert.ok(previewRowWidth(tablet, 1200) < 120);
  const [partial, last] = pack(pages('PPL'), 280);
  assert.equal(previewRowWidth(last, 280), 176);
  assert.ok(new Grid(280).rowHeight(last) <= new Grid(280).rowHeight(partial));
});

test('mixed page proportions cannot raise the last line above the preceding full line', () => {
  const items = pages('PLP');
  items[1].thumbWidth = 256;
  items[2].thumbWidth = 64;
  const [full, last] = pack(items, 350);
  const grid = new Grid(350);
  assert.equal(grid.rowHeight(last), grid.rowHeight(full));
  assert.equal(previewRowWidth(last, 350), 114);
});

test('mixed rows use the shortest fitting height and keep extra space horizontal', () => {
  const items = pages('PL');
  Object.assign(items[0], { thumbWidth: 90, thumbHeight: 120 });
  Object.assign(items[1], { thumbWidth: 160, thumbHeight: 120 });
  const width = 350;
  const grid = new Grid(width);
  const [row] = pack(items, width);
  // The portrait fits at 152vp tall, the landscape would have been 171vp.
  assert.equal(grid.rowHeight(row), 152);
  const portraitWidth = grid.rowHeight(row) * row.cells[0].ratio;
  const landscapeWidth = grid.rowHeight(row) * row.cells[1].ratio;
  assert.equal(portraitWidth, 114);
  assert.ok(landscapeWidth < 2 * portraitWidth);
  assert.ok(width - portraitWidth - landscapeWidth > gap);
  grid.contentWidth = 368;
  assert.equal(pack(items, grid.contentWidth)[0].key, row.key);
  assert.equal(grid.rowHeight(row), 160);
  assert.match(gridSource, /\.width\(this\.rowHeight\(row\) \* cell\.ratio\)\s*\.height\(this\.rowHeight\(row\)\)/);
});

test('an extra wide sprite sets the height for the whole row without scaling up its neighbors', () => {
  const items = pages('PL');
  Object.assign(items[0], { thumbUrl: 'strip', thumbWidth: 80, thumbHeight: 120 });
  Object.assign(items[1], { thumbUrl: 'strip', thumbWidth: 600, thumbHeight: 120, thumbOffsetX: 80 });
  const grid = new Grid(350);
  const [row] = pack(items, 350);
  assert.equal(row.cells[0].sprite.width, 680);
  assert.ok(Math.abs(grid.rowHeight(row) - 228 / 5) < 1e-6);
  grid.rememberSize(row.cells[1], 720, 128);
  const [padded] = pack(items, 350, grid.measured);
  assert.equal(grid.rowHeight(padded), grid.rowHeight(row));
});

test('mixed rows stay in page order, fit the container and reflow across fold and rotation widths', () => {
  const items = pages('PPLLLPPLSPLPSPPPLL'.repeat(8));
  for (const width of [148, 176, 210, 245, 280, 320, 351.5, 390, 572, 760, 952, 1260, 1680, 320]) {
    const rows = pack(items, width);
    assert.deepEqual(rows.flatMap(row => Array.from(row.cells, c => c.item.pageUrl)), items.map(i => i.pageUrl));
    assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
    for (const row of rows) {
      const gaps = gap * (row.cells.length - 1);
      const units = row.cells.reduce((total, c) => total + c.span, 0);
      const rowWidth = previewRowWidth(row, width);
      assert.ok(rowWidth <= width);
      const unit = (rowWidth - gaps) / units;
      assert.ok(unit >= 70);
      const height = new Grid(width).rowHeight(row);
      assert.ok(height > 0 && height <= 2 * unit + 1e-6);
      for (const cell of row.cells) {
        assert.ok(height * cell.ratio <= unit * cell.span + 1e-6, 'image fits without cropping');
      }
    }
  }
  assert.ok(pack(items, 1200).length < pack(items, 360).length);
  for (const width of [0, NaN, -1]) assert.equal(pack(items, width).length, 0);
  assert.equal(pack([], 360).length, 0);
});

test('sprite tiles retain their own orientations as the sheet bounds and padding become known', () => {
  const items = pages('PLP');
  for (const [i, x] of [0, 90, 270].entries()) {
    Object.assign(items[i], { thumbUrl: 'sheet', thumbOffsetX: x, thumbOffsetY: 10 });
  }
  const grid = new Grid();
  const partial = pack(items.slice(0, 2), 350, grid.measured);
  assert.equal(partial[0].cells[0].sprite.width, 270);
  const loaded = pack(items, 350, grid.measured);
  assert.equal(loaded[0].cells[0].sprite.width, 360);
  assert.equal(loaded[0].cells[0].sprite.height, 138);
  grid.rememberSize(loaded[0].cells[0], 400, 144);
  const padded = pack(items, 350, grid.measured);
  assert.deepEqual(spans(padded), [[1, 2], [1]]);
  assert.equal(padded[0].cells[0].sprite.width, 400);
  assert.notEqual(padded[0].key, loaded[0].key);
  assert.equal(padded[0].cells[0].ratio, 90 / 128);
});

test('missing dimensions resolve from the loaded image without duplicate state writes', () => {
  const grid = new Grid();
  const items = pages('P?');
  const first = pack(items, 350, grid.measured)[0];
  grid.rememberSize(first.cells[0], 180, 256);
  grid.rememberSize(first.cells[1], 0, 150);
  grid.rememberSize(first.cells[1], Infinity, 50);
  assert.equal(grid.measured.size, 0);
  grid.rememberSize(first.cells[1], 1000, 600);
  const size = grid.measured.get('img/1');
  grid.rememberSize(first.cells[1], 1000, 600);
  assert.equal(grid.measured.get('img/1'), size);
  const loaded = pack(items, 350, grid.measured);
  assert.deepEqual(spans(loaded), [[1, 2]]);
  assert.notEqual(loaded[0].key, first.key);
});

test('actual image proportions correct inaccurate HTML dimensions before fitting the row', () => {
  const grid = new Grid(350);
  const items = pages('PL');
  const [first] = pack(items, 350);
  grid.rememberSize(first.cells[1], 1600, 800);
  const [loaded] = pack(items, 350, grid.measured);
  assert.equal(loaded.cells[1].ratio, 2);
  assert.equal(grid.rowHeight(loaded), 114);
});

test('appending pages preserves completed rows and both views follow live arrays', () => {
  const items = pages('PL'.repeat(60));
  const initial = pack(items.slice(0, 40), 350);
  const all = pack(items, 350);
  assert.deepEqual(all.slice(0, initial.length).map(r => r.key), initial.map(r => r.key));
  const index = read('pages/Index');
  assert.match(index, /items: allPages \? this\.nativeAllPreviewItems : this\.nativePreviewItems/);
  assert.match(index, /NativePreviewStrip\(\): void[\s\S]*?this\.NativePreviewGrid\(false\)/);
  assert.match(index, /NativeAllPreviewPage\(\): void[\s\S]*?this\.NativePreviewGrid\(true\)/);
  assert.match(index, /this\.openNativeReaderByPageUrl\(url\)/);
  assert.match(gridSource, /\.layoutWeight\(cell\.span\)/);
  assert.match(gridSource, /this\.onOpenPage\(cell\.item\.pageUrl\)/);
  assert.match(gridSource, /\.onSizeChange\(/);
});
