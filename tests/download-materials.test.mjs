import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
const view = read('download/DownloadQueueView');
const method = name => {
  const start = view.indexOf('  private ' + name + '(');
  assert.ok(start >= 0, name);
  return view.slice(start, view.indexOf('\n  }', start) + 4);
};

test('ordinary content keeps theme fills even on devices with immersive material support', () => {
  for (const supported of [true, false]) {
    const page = vm.runInNewContext(stripTypeScriptTypes(
      '(new class DownloadSurface {\n' + ['cardBackground', 'controlBackground', 'filtersActive'].map(method).join('\n') +
      '\n}())'), {
      Color: { Transparent: 'transparent' }, $r: name => name,
      uiMaterial: { isImmersiveMaterialSupported: () => supported }
    });
    assert.equal(page.cardBackground(), 'sys.color.comp_background_primary');
    assert.equal(page.controlBackground(), 'sys.color.comp_background_tertiary');
    Object.assign(page, { filter: 0, group: '', tag: '' });
    assert.equal(page.filtersActive(), false);
    page.group = '待阅';
    assert.equal(page.filtersActive(), true);
  }
});

test('the shelf keeps search in its scrolling title and management uses the native menu material', () => {
  const bar = method('LibraryBar');
  const nativeTitle = read('components/ImmersiveTitleSurface');
  assert.match(nativeTitle, /Navigation\(\)[\s\S]*?\.title\(\{ builder: this\.TitleContent/);
  assert.equal((view.match(/ImmersiveTitleSurface\(\{/g) || []).length, 1);
  assert.match(bar, /ImmersiveTitleSurface\(\{[\s\S]*?this\.LibraryToolbar\(\)/);
  assert.match(view, /@Builder\s+private LibraryToolbar\(/);
  const titleContent = method('LibraryToolbar');
  assert.match(titleContent, /Search\([\s\S]*?\.systemMaterial\(IMMERSIVE_SEARCH_FIELD_MATERIAL\)/);
  assert.match(bar, /surfaceHeight: downloadToolbarHeight\(this\.contentWidth, this\.viewMode === DOWNLOAD_VIEW_ACTIVE\)/);
  assert.match(method('showShelfManagement'), /showActionMenu\(\{\s*systemMaterial: IMMERSIVE_MENU_MATERIAL/);
  assert.equal((titleContent.match(/this\.LibraryControls\(\)/g) || []).length, 2);
  assert.match(method('LibraryControls'), /filtersActive\(\) \? IMMERSIVE_INLINE_SELECTED_MATERIAL : IMMERSIVE_INLINE_MATERIAL/);
  assert.match(method('LibraryControls'), /\.backgroundColor\(this\.filtersActive\(\) \? '#A85474' : this\.controlBackground\(\)\)/);
  assert.match(method('DownloadedPage'), /Scroll\(this\.downloadedScroller\)[\s\S]+this\.LibraryBar\(\)/);
  assert.match(method('ActivePage'), /List\([\s\S]+this\.LibraryBar\(\)/);
});

test('outside the title area only native selection controls and popup APIs use material', () => {
  const select = method('FilterChoice');
  assert.match(select, /Select\([\s\S]*?\.systemMaterial\(IMMERSIVE_INLINE_MATERIAL\)/);
  assert.match(select, /\.menuSystemMaterial\(IMMERSIVE_MENU_MATERIAL\)/);
  assert.match(method('LibraryBar'), /\.bindSheet\([\s\S]*?systemMaterial: IMMERSIVE_SHEET_MATERIAL/);
  assert.match(method('DownloadedCard'), /\.bindContextMenu\([\s\S]*?systemMaterial: IMMERSIVE_MENU_MATERIAL/);
  for (const name of ['PriorityButton', 'Pill', 'FileManagerButton', 'OrderContent', 'TagContent', 'GroupContent']) {
    assert.match(method(name), /\.backgroundColor\(this\.controlBackground\(\)\)/);
    assert.doesNotMatch(method(name), /\.systemMaterial\(/);
  }
  assert.match(method('TextActionButton'), /\.backgroundColor\(primary\(\) \? '#A85474' : \$r\('sys.color.comp_background_tertiary'\)\)/);
  assert.doesNotMatch(method('TextActionButton'), /systemMaterial|Transparent/);
  for (const name of ['TotalProgressBlock', 'DownloadedCard', 'ActiveItemCard', 'EmptyStateContent', 'ActivePage']) {
    const block = method(name);
    assert.match(block, /\.backgroundColor\(this\.cardBackground\(\)\)/, name);
    assert.doesNotMatch(block, /\.systemMaterial\(/, name);
  }
});
