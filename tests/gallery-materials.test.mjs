import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const gallery = read('components/GalleryPagerBar');
const page = read('pages/Index');
function method(name, source = page) {
  const at = source.indexOf('  private ' + name + '(');
  assert.ok(at >= 0, name);
  return source.slice(at, source.indexOf('\n  }', at) + 4);
}

// A material-capable device can still skip rendering it on ordinary content.
// The pager must be legible without consulting any material capability flag.
test('gallery pager keeps solid enabled and disabled backgrounds and the original action', () => {
  let enabled = false, clicks = 0;
  const attrs = {};
  const button = new Proxy({}, { get: (_, name) => value => { attrs[name] = value; return button; } });
  const pager = vm.runInNewContext(stripTypeScriptTypes('new class {' + method('PagerButton', gallery) + '}()'), {
    Button: () => button, ButtonStyleMode: { NORMAL: 0 }, Curve: { EaseOut: 1 }
  });
  const show = () => pager.PagerButton('下页', () => enabled, () => { clicks++; });
  show();
  assert.equal(attrs.systemMaterial, undefined);
  assert.equal(attrs.enabled, false);
  assert.equal(attrs.backgroundColor, '#EEEEEE');
  enabled = true;
  show();
  assert.equal(attrs.backgroundColor, '#F8E4ED');
  assert.equal(attrs.fontColor, '#693A4F');
  assert.equal(attrs.enabled, true);
  attrs.onClick();
  assert.equal(clicks, 1);
});

test('ordinary preview, tag and filter controls keep visible backgrounds regardless of material support', () => {
  for (const name of ['NativePreviewPager', 'NativePreviewStrip', 'PreviewColumnStep', 'WatchedTagSheetTitle',
    'WatchedTagPill', 'WatchedTagSuggestionRow', 'WatchedTagSection', 'WatchedTagSheetContent',
    'SearchFilterCategoryGroups', 'SearchFilterQuickSearches']) {
    const body = method(name);
    assert.match(body, /\.backgroundColor\([^\n]*'#[a-f0-9]{6}'/i, name);
    assert.doesNotMatch(body, /Color\.Transparent|\.shadow\(|\.systemMaterial\(|isImmersiveMaterialSupported/, name);
  }
  assert.match(method('SearchFilterCategoryGroups'), /categorySelected\(option\.bit\) \? '#A85474' : '#F3E3EA'/);
  assert.match(method('WatchedTagSheetTitle'), /canApplyWatchedTagChanges\(\) \? '#A85474' : '#EEEEEE'/);
  const body = method('SearchFilterSheetBody');
  assert.equal(body.match(/\.backgroundColor\('#F5EFF2'\)/g)?.length, 3);
  assert.doesNotMatch(body, /isImmersiveMaterialSupported|IMMERSIVE_SEARCH_FIELD_MATERIAL/);
});

test('native selector, menu, switch and title chips retain their system materials', () => {
  const chips = method('SearchAdvancedTitleBar');
  assert.match(chips, /Toggle\([\s\S]*?\.systemMaterial\(/);
  assert.match(chips, /selectedBackgroundSystemMaterial: IMMERSIVE_SEARCH_CHIP_SELECTED_MATERIAL/);
  assert.match(chips, /selectedBackgroundColor: uiMaterial\.isImmersiveMaterialSupported\(\) \? Color\.Transparent : '#A85474'/);
  assert.match(method('SearchFilterSheetBody'), /Select\([\s\S]*?\.systemMaterial\([\s\S]*?\.menuSystemMaterial\(/);
});
