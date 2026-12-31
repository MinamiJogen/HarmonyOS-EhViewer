import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const privacy = readFileSync(new URL('../entry/src/main/ets/pages/settings/PrivacySettingsCard.ets', import.meta.url), 'utf8');

function method(name) {
  const start = source.indexOf(`  private ${name}(`);
  assert.notEqual(start, -1, `Missing production method ${name}`);
  const end = source.indexOf('\n  }', start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 5);
}

const Harness = vm.runInNewContext(stripTypeScriptTypes(`(class {
  ${['currentFilterRule', 'updateFilterRuleEnabledInState', 'animateManagedListChange', 'removeBookmark'].map(method).join('\n')}
})`), { Curve: { EaseOut: 'ease-out' } });

test('gallery filters use a 48 vp hit target and native switch proportions across settings', () => {
  const row = method('FilterRuleRow');
  const ruleSwitch = row.slice(row.indexOf('Toggle('), row.indexOf('.onChange('));
  assert.match(ruleSwitch, /isOn: this\.currentFilterRule\(rule\)\.enabled/);
  assert.match(ruleSwitch, /\.responseRegion\(.*height: 48/);
  assert.match(ruleSwitch, /\.enabled\(!this\.filterRulesSaving\)/);
  for (const control of (source + privacy).matchAll(/Toggle\(\{ type: ToggleType\.Switch,[\s\S]*?\.onChange\(/g)) {
    assert.doesNotMatch(control[0], /\.(?:width|height|size|scale)\(/);
  }
});

test('retained privacy switches re-read state and cannot retrigger authentication while verifying', () => {
  const rows = new Map(), actions = [];
  let control;
  const builders = privacy.match(/this\.SwitchRow\([\s\S]*?\n      \);/g);
  const toggle = privacy.match(/Toggle\(\{ type: ToggleType\.Switch,[\s\S]*?\n          \}\);/)[0];
  const confirmed = privacy.match(/private confirmedValue\([\s\S]*?\n  \}/)[0];
  const page = vm.runInNewContext(stripTypeScriptTypes(`new class {
    ${confirmed}
    onAppLockChange = flag => actions.push(['lock', flag]);
    onBackgroundPreviewProtectionChange = flag => actions.push(['preview', flag]);
    SwitchRow(title, description, value, enabled, onChange) {
      rows.set(title, () => { ${toggle} });
    }
    build() { ${builders.join('\n')} }
  }`), {
    actions, rows, ToggleType: {}, IMMERSIVE_CONTROL_MATERIAL: {},
    Toggle(opts) {
      control = opts;
      const chain = new Proxy({}, { get: (_, name) => value => { opts[name] = value; return chain; } });
      return chain;
    }
  });
  Object.assign(page, { appLockEnabled: false, appLockAuthInProgress: false, backgroundPreviewProtectionEnabled: true });
  let revisionReads = 0;
  Object.defineProperty(page, 'revision', { get() { return ++revisionReads; } });
  page.build();
  page.appLockAuthInProgress = true;
  rows.get('锁定 App')();
  assert.equal(control.enabled, false);
  control.onChange(true);
  assert.deepEqual(actions, []);
  page.appLockAuthInProgress = false;
  page.appLockEnabled = true;
  page.backgroundPreviewProtectionEnabled = false;
  rows.get('锁定 App')();
  assert.equal(control.isOn, true);
  assert.equal(control.enabled, true);
  assert.equal(control.accessibilityDescription, '已开启');
  rows.get('后台预览保护')();
  assert.equal(control.isOn, false);
  assert.equal(control.accessibilityDescription, '已关闭');
  assert.equal(revisionReads, 3);
  assert.match(source, /PrivacySettingsCard\(\{\s*revision: this\.privacySettingsRevision/);
});

test('stable rule identity reads replacement snapshots and a failed-toggle rollback', () => {
  const page = new Harness();
  const captured = { id: 7, mode: 1, text: 'original', enabled: true };
  page.filterRules = [captured];
  page.updateFilterRuleEnabledInState(7, false);
  assert.notEqual(page.currentFilterRule(captured), captured);
  assert.equal(page.currentFilterRule(captured).enabled, false);
  page.updateFilterRuleEnabledInState(7, true);
  assert.equal(page.currentFilterRule(captured).enabled, true);
  page.filterRules = [{ ...captured, text: 'reloaded', enabled: false }];
  assert.equal(page.currentFilterRule(captured).text, 'reloaded');
  assert.equal(page.currentFilterRule(captured).enabled, false);
});

test('an exiting rule retains its display snapshot without resolving another row', () => {
  const page = new Harness();
  const exiting = { id: 7, mode: 1, text: 'removed', enabled: true };
  page.filterRules = [{ ...exiting, id: 8, text: 'remaining' }];
  assert.equal(page.currentFilterRule(exiting), exiting);
});

test('bookmark deletion animates only UI state and persists after the animation transaction', () => {
  const page = new Harness();
  const events = [];
  page.bookmarks = [{ url: 'a' }, { url: 'b' }];
  page.getUIContext = () => ({
    animateTo(options, update) {
      assert.equal(options.duration, 200);
      events.push('animation-start');
      update();
      events.push('animation-end');
    }
  });
  page.saveBookmarks = () => {
    events.push('persist');
    assert.equal(page.bookmarks.length, 1);
    assert.equal(page.bookmarks[0].url, 'b');
  };
  page.removeBookmark('a');
  assert.deepEqual(events, ['animation-start', 'animation-end', 'persist']);
});
