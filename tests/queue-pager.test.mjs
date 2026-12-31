import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const pager = read('components/QueuePager');
const index = read('pages/Index');
const methods = pager.slice(pager.indexOf('  aboutToAppear()'), pager.indexOf('  build()'));
const watch = pager.match(/@Watch\('([^']+)'\) active:/)[1];
const pageMethod = name => {
  const start = index.indexOf('  private ' + name + '(');
  assert.notEqual(start, -1, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
};

// Exercise the page callbacks and the pager watcher. Native animation frames are not simulated.
function fixture(fine, initial) {
  const owner = pageMethod(fine ? 'SettingsSection' : 'LibrarySection');
  const onSwitch = owner.match(/onSwitch: (\(active: boolean\): void => \{[^}]+\})/)[1];
  const page = vm.runInNewContext(stripTypeScriptTypes(`new class {
    ${pageMethod('setDownloadViewMode')}
    ${pageMethod('syncDownloadSelection')}
    onSwitch = ${onSwitch};
  }`), { DOWNLOAD_VIEW_ACTIVE: 'active', DOWNLOAD_VIEW_DOWNLOADED: 'downloaded' });
  const selected = fine ? 'fineViewSelectedIndexes' : 'downloadViewSelectedIndexes';
  page[selected] = [initial];
  if (!fine) page.syncDownloadSelection();
  const changes = [], animations = [];
  const view = vm.runInNewContext(stripTypeScriptTypes('new class { ' + methods + ' }'));
  function refresh() {
    view.active = page[selected][0] === 1;
    view[watch]();
  }
  Object.assign(view, {
    active: initial === 1,
    controller: { changeIndex: (index, animate) => animations.push([index, animate]) },
    onSwitch(active) {
      changes.push(active);
      page.onSwitch(active);
      refresh();
    }
  });
  view.aboutToAppear();
  return {
    view, changes, animations, selected: () => page[selected][0],
    tap(index) {
      page[selected] = [index];
      if (!fine) page.syncDownloadSelection();
      refresh();
    }
  };
}

for (const fine of [false, true]) {
  test((fine ? 'fine translation' : 'downloads') + ' keeps swipes, title selection and animated jumps in sync', () => {
    for (const initial of [0, 1]) {
      const { view, selected, tap, changes, animations } = fixture(fine, initial);
      assert.equal(view.pageIndex, initial);
      view.pageChanged(initial);
      view.pageChanged(-1);
      view.pageChanged(2);
      assert.deepEqual(changes, []);
      for (const i of [1 - initial, initial, 1, 0]) {
        view.pageChanged(i);
        assert.equal(selected(), i);
      }
      assert.deepEqual(animations, [], 'a swipe must not replay its animation');
      changes.length = 0;
      tap(1);
      tap(1);
      view.pageChanged(1);
      tap(0);
      view.pageChanged(0);
      assert.deepEqual(animations, [[1, true], [0, true]]);
      assert.deepEqual(changes, [], 'controller callbacks must not reselect the title');
    }
  });
}

test('the horizontal pager leaves two-finger gestures to the shelf', () => {
  const judge = pager.match(/\.onGestureJudgeBegin\(([\s\S]+?\n    \})\)/)[1];
  const decide = vm.runInNewContext(stripTypeScriptTypes(judge), {
    GestureControl: { GestureType: { PAN_GESTURE: 'pan' } },
    GestureJudgeResult: { REJECT: 'reject', CONTINUE: 'continue' }
  });
  assert.equal(decide({ type: 'pan' }, { fingerInfos: [{}] }), 'continue');
  assert.equal(decide({ type: 'pan' }, { fingerInfos: [{}, {}] }), 'reject');
  assert.equal(decide({ type: 'pan' }, { fingerList: [{}, {}] }), 'reject');
  assert.equal(decide({ type: 'pinch' }, { fingerInfos: [{}, {}] }), 'continue');
});
