import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('entry/src/main/ets/pages/Index.ets');
const constants = read('entry/src/main/ets/constants/AppConstants.ets');
function method(name) {
  const start = source.indexOf('  private ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

test('application and launcher labels, page headings and notifications all use EhViewer', () => {
  for (const [manifest, resources, key] of [
    ['AppScope/app.json5', 'AppScope', 'app_name'],
    ['entry/src/main/module.json5', 'entry/src/main', 'EntryAbility_label']
  ]) {
    assert.ok(read(manifest).includes('"label": "$string:' + key + '"'));
    const strings = JSON.parse(read(resources + '/resources/base/element/string.json')).string;
    assert.equal(strings.find(item => item.name === key)?.value, 'EhViewer');
  }
  assert.match(constants, /APP_DISPLAY_NAME: string = 'EhViewer'/);
  for (const builder of ['HeaderCard', 'LoginGateOverlay', 'MyBrandHeader']) {
    assert.ok(method(builder).includes("Text($r('app.string.EntryAbility_label'))"));
  }
});

const Page = vm.runInNewContext(stripTypeScriptTypes(`
  ${constants.match(/const PAGE_SIDE_GUTTER:.*;/)[0]}
  ${source.match(/const PROFILE_CONTENT_MAX_WIDTH:.*;/)[0]}
  (class {
    pageViewportWidth = 1;
    pageViewportHeight = 1;
    ${method('viewportLengthToNumber')}
    ${method('updatePageViewportSize')}
    ${method('profileSidePadding')}
    ${method('publicDownloadLocation')}
  })
`));

test('profile and settings keep the list background full width while centering the cards', () => {
  const page = new Page();
  for (const width of [360, 680, 840, 960, 1280, 1720, 680, 360]) {
    page.updatePageViewportSize({ width, height: 900 });
    assert.equal(width - page.profileSidePadding() * 2, Math.min(width, 840) - 20);
  }
  for (const builder of ['MySection', 'SettingsSectionForPage']) {
    const body = method(builder);
    assert.match(body, /\.width\('100%'\)/);
    assert.match(body, /left: this\.profileSidePadding\(\), right: this\.profileSidePadding\(\)/);
    assert.ok(body.includes(".backgroundColor($r('sys.color.ohos_id_color_sub_background'))"));
    assert.doesNotMatch(body, /maxWidth: 840/);
  }
});

test('renaming does not misreport the path provided by the system download picker', () => {
  const page = new Page();
  for (const folder of ['EhViewer', 'E-Harmony', 'com.shuyuan.ehentai']) {
    assert.equal(page.publicDownloadLocation('/storage/Users/currentUser/Download/' + folder),
      '文件管理中的位置：我的手机/Download/' + folder);
  }
  assert.equal(page.publicDownloadLocation('/different/root'), '已连接系统公共下载目录');
});
