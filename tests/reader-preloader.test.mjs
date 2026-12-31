import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';

// Exercise the actual queue. Resolve each transfer explicitly, including
// out-of-order completions from a previous reader session.
const source = readFileSync(new URL('../entry/src/main/ets/reader/ReaderPreloader.ets', import.meta.url), 'utf8');
const ReaderPreloader = vm.runInNewContext(stripTypeScriptTypes(`(() => {
  ${source.replace(/^import .*;$/gm, '').replace(/^export /gm, '')}
  return ReaderPreloader;
})()`));

function createPreloader(backgroundLimit = 2) {
  const loads = [];
  const preloader = new ReaderPreloader((index) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    const value = { page: { pageIndex: index }, displayUrl: `file:///page-${index}-${loads.length}.jpg` };
    loads.push({
      index, value, settled: false,
      async finish(error) {
        assert.equal(this.settled, false, 'Each transfer can finish only once');
        this.settled = true;
        if (error) reject(error);
        else resolve(value);
        await setImmediate();
      }
    });
    return promise;
  }, backgroundLimit);
  const started = () => loads.map(load => load.index);
  const active = () => loads.filter(load => !load.settled).map(load => load.index);
  return { preloader, loads, started, active };
}

test('a swipe reuses queued, in-flight and ready page promises across overlapping windows', async () => {
  const { preloader, loads, started } = createPreloader();
  preloader.focus(5, 12, 2);
  const current = preloader.request(5);
  const next = preloader.request(6);
  const queued = preloader.request(7);
  assert.equal(preloader.request(6), next);
  assert.equal(preloader.request(7), queued);
  assert.deepEqual(started(), [5, 6, 4]);

  await loads[1].finish();
  assert.equal(await next, loads[1].value);
  preloader.focus(6, 12, 2);
  assert.equal(preloader.ready(6), loads[1].value);
  assert.equal(preloader.request(5), current);
  assert.equal(preloader.request(6), next);
  assert.equal(preloader.request(7), queued);
  await loads[3].finish();
  assert.equal(await queued, loads[3].value);
  preloader.focus(5, 12, 2);
  assert.equal(preloader.ready(6), loads[1].value);
  assert.equal(preloader.ready(7), loads[3].value);
  assert.deepEqual(started(), [5, 6, 4, 7, 3], 'Only the newly exposed edge needs a new transfer');
});

test('distance wins first, then reading direction, even when queued pages have subscribers', async () => {
  const { preloader, loads, started } = createPreloader(1);
  preloader.focus(9, 12, 0);
  await loads[0].finish();
  preloader.focus(3, 12, 3);
  preloader.request(6);
  for (let i = 1; i <= 7; i++) await loads[i].finish();
  assert.deepEqual(started(), [9, 3, 2, 4, 1, 5, 0, 6]);
  preloader.focus(10, 12, 3);
  for (let i = 8; i < 13; i++) await loads[i].finish();
  assert.deepEqual(started().slice(8), [10, 11, 9, 8, 7]);
  assert.equal(preloader.contains(12), false);
  assert.equal(preloader.ready(3), undefined);
});

test('the two background slots stay bounded and leave room for a new visible page', async () => {
  const { preloader, loads, active, started } = createPreloader();
  preloader.focus(3, 15, 3);
  assert.deepEqual(active(), [3, 4, 2]);
  const queued = preloader.request(5);
  await loads[0].finish();
  assert.deepEqual(active(), [4, 2]);

  preloader.focus(10, 15, 2);
  await assert.rejects(queued, /已离开预载范围/);
  await assert.rejects(preloader.request(3), /已离开预载范围/);
  assert.equal(preloader.ready(3), undefined);
  assert.deepEqual(active(), [4, 2, 10]);
  await loads[1].finish();
  assert.equal(preloader.ready(4), undefined, 'A late result outside the new window is discarded');
  assert.deepEqual(active(), [2, 10, 11]);
  await loads[3].finish();
  assert.deepEqual(active(), [2, 11]);
  await loads[2].finish();
  assert.deepEqual(active(), [11, 9]);
  assert.deepEqual(started(), [3, 4, 2, 10, 11, 9]);
});

test('a jump at capacity gets the next slot and a quick reversal rejoins the old transfer', async () => {
  const { preloader, loads, active } = createPreloader();
  preloader.focus(0, 25, 3);
  assert.equal(preloader.contains(-1), false);
  const initial = preloader.request(0);
  preloader.focus(15, 25, 3);
  assert.deepEqual(active(), [0, 1, 2]);
  await loads[1].finish();
  assert.deepEqual(active(), [0, 2, 15]);
  preloader.focus(0, 25, 3);
  assert.equal(preloader.request(0), initial);
  await loads[0].finish();
  assert.equal(await initial, preloader.ready(0));
  assert.deepEqual(active(), [2, 15]);
});

test('a failed transfer retries once per request group and render errors match the exact file', async () => {
  const { preloader, loads, started } = createPreloader();
  preloader.focus(0, 1, 3);
  const failed = preloader.request(0);
  await loads[0].finish(new Error('network unavailable'));
  await assert.rejects(failed, /network unavailable/);
  assert.equal(preloader.ready(0), undefined);
  const retry = preloader.request(0);
  assert.notEqual(retry, failed);
  assert.equal(preloader.request(0), retry);
  await loads[1].finish();
  const first = await retry;
  assert.equal(preloader.invalidate(0, first.displayUrl), first);
  assert.equal(preloader.ready(0), undefined);
  const replacement = preloader.request(0);
  await loads[2].finish();
  assert.equal(preloader.invalidate(0, first.displayUrl), undefined);
  assert.equal(preloader.ready(0), await replacement);
  assert.deepEqual(started(), [0, 0, 0]);
});

test('clearing rejects queued and running jobs, isolating late success and failure from a new session', async () => {
  const { preloader, loads, started } = createPreloader(1);
  preloader.focus(2, 8, 2);
  const old = [2, 3, 1].map(index => preloader.request(index));
  preloader.clear();
  await Promise.all(old.map(result => assert.rejects(result, /阅读页已失效/)));
  assert.equal(preloader.contains(2), false);

  preloader.focus(2, 8, 2);
  const current = preloader.request(2);
  const next = preloader.request(3);
  await loads[0].finish();
  assert.equal(preloader.ready(2), undefined);
  assert.equal(preloader.request(2), current);
  await loads[1].finish(new Error('obsolete failure'));
  assert.equal(preloader.request(3), next);
  assert.deepEqual(started(), [2, 3, 2, 3], 'Old callbacks cannot free new slots');
  await loads[2].finish();
  await loads[3].finish();
  assert.equal(await current, loads[2].value);
  assert.equal(await next, loads[3].value);
  assert.deepEqual(started(), [2, 3, 2, 3, 1]);
});

test('translation joins an existing preload without ever creating or retrying an image transfer', async () => {
  const { preloader, started, loads } = createPreloader();
  preloader.focus(0, 10, 1);
  assert.equal(preloader.existing(8), undefined);
  const pending = preloader.existing(1);
  assert.equal(pending, preloader.request(1));
  await loads[1].finish(new Error('offline'));
  await assert.rejects(pending, /offline/);
  assert.equal(preloader.existing(1), undefined);
  assert.deepEqual(started(), [0, 1]);
  await loads[0].finish();
  assert.equal(await preloader.existing(0), preloader.ready(0));
});
