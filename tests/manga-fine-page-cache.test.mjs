import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const file = new URL('../entry/src/main/ets/reader/translation/FinePageCache.ets', import.meta.url);
const source = readFileSync(file, 'utf8').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const script = new vm.Script(stripTypeScriptTypes(source + '\n; finePageCache'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const visible = () => true;
const MiB = 1024 * 1024;

function fixture() {
  const released = [];
  const calls = [];
  const cache = script.runInNewContext({ releaseReaderMap: async bitmap => released.push(bitmap.id) });
  const layer = (id, size = 8) => ({
    bitmap: { id, getPixelBytesNumber: () => size * MiB },
    positions: [.1, .2, .3, .4], styles: [6]
  });
  const build = (id, size) => async active => {
    assert.ok(active());
    calls.push(id);
    return layer(id, size);
  };
  const put = async (id, size) => {
    const result = await cache.acquire(id, build(id, size), visible);
    cache.release(id, result);
    return result;
  };
  return { cache, build, put, layer, released, calls };
}

test('a synchronous peek and concurrent consumers share the same geometry, patch and leases', async () => {
  const { cache, build, released, calls } = fixture();
  const [a,b] = await Promise.all([cache.acquire('page',build('one'),visible),
    cache.acquire('page',build('one'),visible)]);
  const c = cache.peek('page');
  assert.ok(a.bitmap);
  assert.equal(a,b);
  assert.equal(a,c);
  cache.release('other',a);
  cache.release('page',b);
  cache.release('page',a);
  cache.clear();
  assert.equal(cache.peek('page'),undefined);
  assert.deepEqual(released,[]);
  cache.release('page',c);
  cache.release('page',c);
  assert.deepEqual(released,['one']);
  assert.deepEqual(calls,['one']);
});

test('a queued page gets priority over warmups, its stale owner cannot cancel a new reader', async () => {
  const { cache, build, calls } = fixture();
  let stale = false;
  cache.prefetch('next',build('next'),visible);
  cache.prefetch('far',build('old'),() => !stale);
  const hit = cache.acquire('far',build('foreground'),visible);
  cache.prefetch('drop',build('no'),() => !stale);
  stale = true;
  const result = await hit;
  await tick();
  assert.equal(result.bitmap.id,'foreground');
  assert.deepEqual(calls,['foreground','next']);
  cache.release('far',result);
  const warm = cache.peek('next');
  assert.equal(warm.bitmap.id,'next');
  cache.release('next',warm);
});

test('a visible consumer takes over running work after a speculative request moves away', async () => {
  const { cache, build, calls, layer, released } = fixture();
  let active, finish, warm = true, show = true;
  const work = check => {
    active = check;
    return new Promise(resolve => { finish = resolve; });
  };
  cache.prefetch('next',work,() => warm);
  await tick();
  const first = cache.acquire('next',build('unused'),() => show);
  const second = cache.acquire('next',build('unused'),visible);
  warm = false;
  show = false;
  assert.ok(active());
  const result = layer('inflight');
  finish(result);
  assert.equal(await first, undefined);
  assert.equal(await second, result);
  assert.deepEqual(calls,[]);
  cache.release('next',result);
  cache.clear();
  assert.deepEqual(released,['inflight']);
});

test('a cancelled worker cannot swallow a fresh request for the same page', async () => {
  const { cache, build, calls, layer, released } = fixture();
  let live = true, check, finish;
  const old = cache.acquire('a', active => new Promise(resolve => {
    check = active;
    finish = resolve;
  }), () => live);
  await tick();
  live = false;
  assert.equal(check(),false);
  const fresh = cache.acquire('a',build('fresh'),visible);
  finish(layer('stale'));
  assert.equal(await old,undefined);
  assert.equal((await fresh).bitmap.id,'fresh');
  assert.deepEqual(calls,['fresh']);
  assert.deepEqual(released,['stale']);
});

test('closing a reader drops pending work, late results, and old leases without affecting newly opened pages', async () => {
  const { cache, build, calls, layer, released } = fixture();
  const pinned = await cache.acquire('pin', build('old'), visible);
  let finish;
  const busy = cache.acquire('busy', () => new Promise(resolve => { finish = resolve; }), visible);
  await tick();
  const queued = cache.acquire('later',build('discarded'),visible);
  cache.clear();
  assert.equal(await queued,undefined);
  assert.equal(await busy,undefined);
  assert.equal(cache.peek('pin'),undefined);
  const next = cache.acquire('pin',build('new'),visible);
  finish(layer('stale'));
  const current = await next;
  assert.notEqual(current,pinned);
  cache.release('pin',pinned);
  cache.release('pin',pinned);
  assert.deepEqual(calls,['old','new']);
  assert.deepEqual(released,['stale','old']);
  cache.clear();
  cache.release('pin',current);
  assert.deepEqual(released,['stale','old','new']);
});

test('byte cap evicts unpinned LRU first, skips pinned pages and recovers on release',async () => {
  const { cache, build, put, released } = fixture();
  const first = await put('a',14);
  await put('b',14);
  await put('c',14);
  const again = cache.peek('a');
  assert.equal(first,again);
  cache.release('a',again);
  await put('d',14);
  assert.equal(cache.peek('b'),undefined);
  assert.deepEqual(released,['b']);
  const visibleC = cache.peek('c');
  await put('e',14);
  assert.deepEqual(released,['b','a']);
  const large = await cache.acquire('large',build('large',43),visible);
  assert.deepEqual(released,['b','a','d','e']);
  cache.release('c',visibleC);
  assert.deepEqual(released,['b','a','d','e','c']);
  cache.release('large',large);
  cache.clear();
  assert.equal(released.at(-1),'large');
});

test('count cap also bounds tiny position-only results and repeated speculative work',async () => {
  const { cache, build, calls } = fixture();
  const positions = { positions: [.1,.2,.3,.4], styles:[0] };
  await cache.acquire('coords',async () => positions,visible);
  cache.release('coords',positions);
  for (let i = 0; i < 50; i++) cache.prefetch(String(i),build(i,1),visible);
  cache.prefetch('49',build('duplicate'),visible);
  await tick();
  assert.deepEqual(calls,[44,45,46,47,48,49]);
  assert.equal(cache.peek('coords'),undefined);
  assert.equal(cache.peek('43'),undefined);
  assert.equal(cache.peek('49').bitmap.id,49);
});

test('empty, invalid, failed and stale requests never poison the queue, failures remain retryable',async () => {
  const { cache, build, layer, calls, released } = fixture();
  assert.equal(await cache.acquire('',build('empty'),visible),undefined);
  assert.equal(await cache.acquire('a',build('invisible'),() => false),undefined);
  assert.equal(await cache.acquire('a',build('gone'),() => { throw Error('gone'); }),undefined);
  for (const fail of [async () => { throw Error('offline'); }, async () => undefined, async () => {
    const item = layer('empty');
    item.styles = [];
    return item;
  }]) {
    assert.equal(await cache.acquire('a',fail,visible),undefined);
    assert.equal(cache.peek('a'),undefined);
  }
  assert.deepEqual(released,['empty']);
  assert.equal((await cache.acquire('a',build('success'),visible)).bitmap.id,'success');
  assert.deepEqual(calls,['success']);
});

test('during a fast swipe, stale windows give up their reservations before the current worker finishes', async () => {
  const { cache, build, calls } = fixture();
  let finish, index = -1;
  const busy = cache.acquire('slow', () => new Promise(resolve => { finish = resolve; }), visible);
  await tick();
  const skipped = [];
  for (let i = 0; i < 7; i++) {
    index = i;
    skipped.push(cache.acquire('page-' + i, build(i), () => index === i));
  }
  const current = skipped.pop();
  assert.deepEqual(await Promise.all(skipped),Array(6).fill(undefined));
  finish(undefined);
  assert.equal(await busy,undefined);
  assert.equal((await current).bitmap.id,6);
  assert.deepEqual(calls,[6]);
});

test('a full-resolution current page and all three neighbouring layers fit together', async () => {
  const {cache, build, released} = fixture();
  const maximum = 3500000 * 4 / MiB;
  const active = await cache.acquire('current',build('current',maximum),visible);
  for (const id of ['next','following','previous']) cache.prefetch(id,build(id,maximum),visible);
  await tick();
  const next = cache.peek('next');
  assert.ok(next);
  assert.deepEqual(released,[]);
  cache.release('next',next);
  cache.release('current',active);
  cache.clear();
  assert.equal(released.length,4);
});
