import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { createDownloadRuntime } from './download-runtime-fixture.mjs';

// Re-evaluate Index for each routed view. Ordinary imported modules and
// AppStorage are shared across views in the same simulated app process.
// This does not run ArkUI, real network requests, database I/O, or device tasks.
// Run with Node.js 22.13+: node --test tests/download-runtime.test.mjs
const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const appConstants = readFileSync(new URL('../entry/src/main/ets/constants/AppConstants.ets', import.meta.url), 'utf8');
const modelConstants = readFileSync(new URL('../entry/src/main/ets/download/DownloadModels.ets', import.meta.url), 'utf8');
const queueView = readFileSync(new URL('../entry/src/main/ets/download/DownloadQueueView.ets', import.meta.url), 'utf8');
const parserSource = readFileSync(new URL('../entry/src/main/ets/storage/PreferenceParsers.ets', import.meta.url), 'utf8');
const recordSource = readFileSync(new URL('../entry/src/main/ets/utils/RecordUtils.ets', import.meta.url), 'utf8');
const globals = source.split('\n')
  .filter((line) => /^(?:let|const) (?:DOWNLOAD_RUNTIME_\w+)\b/.test(line)).join('\n');
const constants = [...appConstants.split('\n'), ...modelConstants.split('\n'), ...queueView.split('\n')]
  .filter((line) => /^export const (?:DOWNLOAD_STATUS_\w+|DOWNLOAD_VIEW_\w+|DOWNLOAD_DEFAULT_LABEL|DOWNLOAD_ROUTE_\w+|LIBRARY_DOWNLOADS)\b/.test(line))
  .join('\n').replace(/^export /gm, '');

function productionMethod(name) {
  const start = source.search(new RegExp(`\\n  private (?:async )?${name}\\(`));
  assert.notEqual(start, -1, `Missing production download method: ${name}`);
  const tail = source.slice(start + 1);
  const end = tail.slice(1).search(/\n  (?:private |aboutTo|@Builder)/);
  assert.notEqual(end, -1, `Missing end of production download method: ${name}`);
  return tail.slice(0, end + 1);
}

function productionFunction(text, name) {
  const start = text.search(new RegExp(`(?:^|\\n)export function ${name}\\(`));
  assert.notEqual(start, -1, `Missing production function: ${name}`);
  const tail = text.slice(start).trimStart();
  const end = tail.slice(1).search(/\n(?:export )?function /);
  return (end < 0 ? tail : tail.slice(0, end + 1)).replace(/^export /, '');
}

const parserFunctions = [
  ...['readObjectString', 'readObjectNumber'].map((name) => productionFunction(recordSource, name)),
  ...['parseLocalGalleryRecord', 'normalizeDownloadPageErrors', 'parseDownloadPageErrors',
    'parseDownloadPageErrorsFromObject'].map((name) => productionFunction(parserSource, name))
];

const fieldNames = [
  'downloadItems', 'downloadWorkerRunning', 'downloadActiveKey', 'downloadWaitKeys',
  'downloadCancelKeys', 'downloadRemovedKeys', 'downloadStartRequestedKeys', 'downloadRunGenerations',
  'downloadPageTransferFractions', 'downloadActiveRequests', 'downloadPersistVersions', 'downloadPersistQueue',
  'downloadQueueRevision', 'downloadManagerStatus',
  'downloadRuntimeItemsJson', 'downloadRuntimeWorkerRunning', 'downloadRuntimeRevision',
  'siteMode', 'downloadImportExportText'
];
const fields = fieldNames.map((name) => source.split('\n').find((line) =>
  new RegExp(`\\b${name}\\s*:`).test(line) && line.trimEnd().endsWith(';')) ?? '')
  .join('\n').replace(/@\w+(?:\([^)]*\))?\s*/g, '');
const methods = [
  'ensureDownloadRuntimeStorageDefaults', 'runtimeStringArray', 'updateRuntimeStringArray', 'isRuntimeStringArrayMarked',
  'publishDownloadRuntimeStorage',
  'downloadKey', 'toDownloadItem', 'cloneDownloadItem', 'normalizeDownloadStatus',
  'runtimeDownloadItemsSnapshot', 'findDownloadItem', 'findDownloadItemByKey', 'sharedDownloadItemByKey',
  'isDownloadKeyCancelled', 'isDownloadKeyRemoved', 'markDownloadKeyRemoved', 'clearDownloadKeyRemoved',
  'filterRemovedDownloadItems', 'isDownloadKeyRunningInCurrentProcess', 'latestDownloadItem',
  'activeDownloadRuntimeKey', 'downloadItemsSource', 'downloadDisplayItem',
  'publishSharedDownloadItems', 'saveDownloadItems', 'bumpDownloadQueueRevision',
  'recoverInterruptedDownloads', 'replaceDownloadItem', 'replaceDownloadItemInternal', 'updateDownloadProgress',
  'enqueueSharedDownloadWaitKey', 'removeSharedDownloadWaitKey', 'enqueueDownloadWaitKey',
  'currentDownloadRunGeneration', 'bumpDownloadRunGeneration', 'startDownloadItem', 'pauseDownloadItem',
  'uiAbilityContext', 'ensureDownloadWorker', 'runDownloadWorker', 'nextRunnableDownload',
  'hasRunnableDownload', 'markDownloadItemRunning',
  'startAllDownloads', 'pauseAllDownloads', 'scheduleDownloadItemPersist', 'scheduleDownloadItemDelete',
  'invalidateDownloadPersistForKey', 'upsertDownloadItemToDatabase', 'deleteDownloadItemFromDatabase',
  'isDownloadItemRunning', 'isDownloadItemQueued', 'updateDownloadPageTransferFraction',
  'downloadStatusLabel', 'downloadItemStatusLabel',
  'clearDownloadPageTransferFraction', 'clearDownloadTransferProgress', 'downloadPageTransferFractionSum',
  'registerDownloadActiveRequest', 'unregisterDownloadActiveRequest', 'cancelDownloadActiveRequests',
  'toggleGalleryQueue', 'addGalleryDownload', 'importDownloadCsv', 'parseDownloadItems', 'shouldStopDownload',
  'exportDownloadCsv', 'setDownloadCsvText', 'downloadCsvCell', 'downloadCsvCover', 'downloadCsvLine',
  ...[...source.matchAll(/\n  private (?:async )?([A-Za-z]*ImageQuality|downloadUsesOriginalImage|startDownloadItems)\(/g)].map((match) => match[1])
];
const harnessSource = stripTypeScriptTypes(`(() => {
  ${globals}
  ${constants}
  ${parserFunctions.join('\n')}
  return {
    Harness: class DownloadRuntimeHarness {
      ${fields}
      ${methods.map(productionMethod).join('\n')}
    },
    seed(items: DownloadQueueItem[], running: boolean, activeKey: string,
      waitKeys: string[] = [], startKeys: string[] = []): void {
      downloadRuntime.itemsSnapshot = items;
      downloadRuntime.itemsInitialized = true;
      downloadRuntime.workerRunning = running;
      downloadRuntime.activeKey = activeKey;
      downloadRuntime.waitKeys = waitKeys;
      downloadRuntime.startRequestedKeys.clear();
      for (const key of startKeys) downloadRuntime.startRequestedKeys.add(key);
    },
    worker(running: boolean, activeKey: string): void {
      downloadRuntime.workerRunning = running;
      downloadRuntime.activeKey = activeKey;
    },
    flushPersistence(): Promise<void> {
      return downloadRuntime.persistQueue;
    }
  };
})()`);

function item(overrides = {}) {
  return {
    gid: 123, site: 'e', token: 'token', title: 'Gallery', titleJpn: '', cover: '',
    detailUrl: 'https://gallery.example/g/123/token/', uploader: 'uploader',
    categoryLabel: 'Manga', posted: 'posted', pages: 100, language: 'Japanese', rating: 4,
    imageQuality: 'compressed', status: 'downloading', label: 'default', queuedAt: 'queued', lastAction: 'downloading',
    downloaded: 12, total: 100, failedCount: 0, archiveUri: '', createdAt: 'created',
    updatedAt: 'updated', currentPage: 12, currentPageLabel: '12/100',
    speedBytesPerSecond: 4096, remainingSeconds: 30, downloadDir: '/public/e-123',
    error: '', pageErrors: [], ...overrides
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function createRuntime() {
  const storage = new Map();
  const preferences = new Map();
  const persistence = [];
  const workerStarts = [];
  const toasts = [];
  let revision = 0;
  const imports = {
    downloadRuntime: createDownloadRuntime(),
    DOWNLOAD_INFO_HEADER: modelConstants.match(/export const DOWNLOAD_INFO_HEADER: string =\s*'([^']+)';/)[1],
    AppStorage: {
      has: (key) => storage.has(key),
      get: (key) => storage.get(key),
      set: (key, value) => storage.set(key, value),
      setOrCreate: (key, value) => storage.set(key, value)
    },
    clampNumber: (value, minimum, maximum) => Math.min(Math.max(value, minimum), maximum),
    GallerySite: { E: 'e', EX: 'ex' },
    EhUrl: { galleryDetail: (site, gid, token) => `https://${site}.example/g/${gid}/${token}/` }
  };
  const entry = new vm.Script(harnessSource);
  const evaluateEntry = () => entry.runInNewContext({ ...imports });
  const runtime = evaluateEntry();
  const links = {
    downloadRuntimeItemsJson: 'download_runtime_items_snapshot',
    downloadRuntimeWorkerRunning: 'download_runtime_worker_running',
    downloadRuntimeRevision: 'download_runtime_revision'
  };

  function page(items = [], { realPersistence = false, rejectDetachedState = false } = {}) {
    const disposedProperties = new Set(['downloadItems', 'downloadQueueRevision', 'downloadRuntimeRevision',
      'downloadRuntimeItemsJson', 'downloadManagerStatus', 'isReady', 'downloadViewMode']);
    const { Harness } = evaluateEntry();
    const page = new Proxy(new Harness(), {
      get(target, property, receiver) {
        if (rejectDetachedState && target.downloadPageDetached && disposedProperties.has(property)) {
          throw new Error(`Read from popped route: ${property}`);
        }
        if (links[property] && storage.has(links[property])) return storage.get(links[property]);
        return Reflect.get(target, property, receiver);
      },
      set(target, property, value) {
        if (rejectDetachedState && target.downloadPageDetached && disposedProperties.has(property)) {
          throw new Error(`Write to popped route: ${property}`);
        }
        if (links[property]) storage.set(links[property], value);
        target[property] = value;
        return true;
      }
    });
    page.downloadItems = items;
    page.libraryPanel = -1;
    page.readString = (key, fallback) => preferences.get(key) ?? fallback;
    page.readBoolean = (key, fallback) => preferences.get(key) ?? fallback;
    page.readNumber = (key, fallback) => preferences.get(key) ?? fallback;
    page.writeValue = (key, value) => preferences.set(key, value);
    page.nowLabel = () => `updated-${++revision}`;
    if (!realPersistence) page.scheduleDownloadItemPersist = (current) => persistence.push(current);
    page.reconcileDownloadViewMode = () => {};
    page.refreshDownloadRuntimeState = () => {};
    page.setDownloadViewMode = () => {};
    page.categoryBitFromLabel = () => 4;
    page.ensureDownloadLabelExists = () => {};
    page.toast = (message) => toasts.push(message);
    page.ensureDownloadWorker = () => workerStarts.push(page);
    return page;
  }
  return { ...runtime, page, storage, preferences, persistence, workerStarts, toasts };
}

test('adding from another page starts the queued download after the worker owner has detached', async () => {
  const runtime = createRuntime();
  runtime.seed([], false, '');
  const owner = runtime.page();
  const observer = runtime.page();
  const production = Object.getPrototypeOf(owner);
  const abilityContext = {};
  const finishFirst = deferred();
  const started = [];
  let workerCompletion;
  let ownerAttached = true;
  owner.getUIContext = () => {
    if (!ownerAttached) throw new Error('page detached');
    return { getHostContext: () => abilityContext };
  };
  owner.runDownloadWorker = (context) => {
    workerCompletion = production.runDownloadWorker.call(owner, context);
  };
  owner.runGalleryDownload = async (task, generation, context) => {
    started.push({ gid: task.gid, generation, context });
    if (task.gid === 123) await finishFirst.promise;
  };
  owner.ensureDownloadWorker = production.ensureDownloadWorker;
  observer.ensureDownloadWorker = production.ensureDownloadWorker;
  observer.updateDownloadStatePolling = () => {};

  owner.addGalleryDownload(item(), 'compressed');
  assert.deepEqual(started, [{ gid: 123, generation: 1, context: abilityContext }]);
  ownerAttached = false;
  observer.addGalleryDownload(item({ gid: 456 }), 'compressed');
  assert.equal(observer.isDownloadItemQueued(observer.findDownloadItemByKey('e-456')), true);
  finishFirst.resolve();
  await workerCompletion;

  assert.deepEqual(started, [
    { gid: 123, generation: 1, context: abilityContext },
    { gid: 456, generation: 1, context: abilityContext }
  ]);
  assert.equal(runtime.storage.get('download_runtime_worker_running'), false);
});

test('opening another Index initializes only absent storage keys and preserves active controls', () => {
  const runtime = createRuntime();
  const first = runtime.page();
  first.ensureDownloadRuntimeStorageDefaults();
  for (const [key, value] of [
    ['download_runtime_items_snapshot', '[{"gid":123}]'], ['download_runtime_active_key', 'e-123'],
    ['download_runtime_worker_running', true], ['download_runtime_revision', 17],
    ['download_runtime_cancel_keys', '["e-999"]'], ['download_runtime_removed_keys', '["e-888"]'],
    ['download_route_event_id', 5], ['download_route_target', 'active']
  ]) runtime.storage.set(key, value);
  const before = [...runtime.storage.entries()];
  runtime.page().ensureDownloadRuntimeStorageDefaults();
  assert.deepEqual([...runtime.storage.entries()], before);
});

test('the shared worker publishes live progress and stop events without flushing preferences', () => {
  const runtime = createRuntime();
  const owner = runtime.page();
  runtime.seed([item()], true, 'e-123');
  owner.publishDownloadRuntimeStorage();
  assert.equal(runtime.storage.get('download_runtime_worker_running'), true);
  assert.equal(runtime.storage.get('download_runtime_active_key'), 'e-123');
  assert.equal(runtime.preferences.size, 0);
  owner.publishDownloadRuntimeStorage([item({ downloaded: 51 })]);
  assert.equal(JSON.parse(runtime.storage.get('download_runtime_items_snapshot'))[0].downloaded, 51);
  assert.equal(runtime.preferences.size, 0);
  owner.downloadWorkerRunning = true;
  owner.downloadActiveKey = 'e-123';
  runtime.worker(false, '');
  owner.publishDownloadRuntimeStorage();
  assert.equal(runtime.storage.get('download_runtime_worker_running'), false);
  assert.equal(runtime.storage.get('download_runtime_active_key'), '');
  assert.equal(runtime.preferences.size, 0);
});

test('another active task and a fresh persisted heartbeat cannot make an interrupted task running', () => {
  const runtime = createRuntime();
  const interrupted = item();
  const active = item({ gid: 456 });
  runtime.seed([interrupted, active], true, 'e-456');
  runtime.preferences.set('download_runtime_worker_running', true);
  runtime.preferences.set('download_runtime_active_key', 'e-123');
  runtime.preferences.set('download_runtime_heartbeat_at', Date.now());
  const observer = runtime.page([interrupted, active]);
  observer.downloadWorkerRunning = true;
  observer.downloadActiveKey = 'e-123';
  assert.equal(observer.isDownloadKeyRunningInCurrentProcess('e-123'), false);
  assert.equal(observer.isDownloadItemRunning(interrupted), false);
  assert.equal(observer.isDownloadItemRunning(active), true);
  assert.equal(observer.isDownloadItemRunning({ ...active, status: 'paused' }), false);
  assert.equal(observer.isDownloadItemRunning({ ...active, status: 'complete' }), false);
});

test('waiting means an actual live queue entry, rather than a persisted waiting status alone', () => {
  const runtime = createRuntime();
  const waiting = item({ status: 'waiting' });
  runtime.seed([waiting], false, '', ['e-123'], ['e-123']);
  const observer = runtime.page();
  assert.equal(observer.isDownloadItemQueued(waiting), false);
  runtime.worker(true, 'e-456');
  assert.equal(observer.isDownloadItemQueued(waiting), true);
  assert.equal(observer.isDownloadItemRunning(waiting), false);
  assert.equal(observer.isDownloadItemQueued(item({ gid: 789, status: 'waiting' })), false);
});

test('process recovery makes interrupted downloading and waiting records restartable without losing progress', () => {
  const runtime = createRuntime();
  runtime.seed([], false, '');
  runtime.preferences.set('download_runtime_worker_running', true);
  runtime.preferences.set('download_runtime_active_key', 'e-123');
  runtime.preferences.set('download_runtime_heartbeat_at', Date.now());
  const originals = [item(), item({ gid: 456, status: 'waiting', downloaded: 0 })];
  const recovered = runtime.page().recoverInterruptedDownloads(originals);
  for (let index = 0; index < recovered.length; index++) {
    assert.equal(recovered[index].status, 'paused');
    assert.equal(recovered[index].downloaded, originals[index].downloaded);
    assert.equal(recovered[index].downloadDir, originals[index].downloadDir);
  }
  const observer = runtime.page(recovered);
  assert.equal(observer.isDownloadItemRunning(recovered[0]), false);
  assert.equal(observer.isDownloadItemQueued(recovered[1]), false);
  observer.saveDownloadItems();
  observer.startDownloadItem(recovered[1]);
  assert.equal(runtime.workerStarts.length, 1);
  assert.equal(observer.latestDownloadItem(recovered[1]).status, 'waiting');
});

test('recovery preserves a real shared active task and its queued sibling', () => {
  const runtime = createRuntime();
  const active = item();
  const waiting = item({ gid: 456, status: 'waiting' });
  runtime.seed([active, waiting], true, 'e-123', ['e-456'], ['e-456']);
  const recovered = runtime.page().recoverInterruptedDownloads([active, waiting]);
  assert.equal(recovered[0].status, 'downloading');
  assert.equal(recovered[1].status, 'waiting');
});

test('observer pause and continue resolve the latest item, retain sibling progress, and cancel the owner request', () => {
  const runtime = createRuntime();
  const staleA = item();
  const staleB = item({ gid: 456, status: 'paused', downloaded: 2 });
  runtime.seed([staleA, staleB], true, 'e-123');
  const owner = runtime.page([staleA, staleB]);
  const observer = runtime.page([staleA, staleB]);
  let destroyed = 0;
  owner.registerDownloadActiveRequest('e-123', { destroy: () => destroyed++ });
  owner.updateDownloadProgress(staleA, 'downloading', 60, 100, 0, 'page 60', 60,
    8000, 10, staleA.downloadDir, '', []);
  owner.replaceDownloadItem({ ...staleB, downloaded: 40, lastAction: 'new sibling progress' });

  observer.pauseDownloadItem(staleA);
  assert.equal(destroyed, 1);
  assert.equal(owner.latestDownloadItem(staleA).status, 'paused');
  assert.equal(owner.latestDownloadItem(staleA).downloaded, 60);
  assert.equal(owner.latestDownloadItem(staleB).downloaded, 40);
  assert.equal(owner.isDownloadItemRunning(owner.latestDownloadItem(staleA)), false);

  observer.startDownloadItem(staleA);
  assert.equal(owner.latestDownloadItem(staleA).status, 'waiting');
  assert.equal(owner.latestDownloadItem(staleA).downloaded, 60);
  assert.equal(owner.latestDownloadItem(staleB).downloaded, 40);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 2);
});

test('owner pause then observer continue clears cancellation and shares the new run generation in every view', () => {
  const runtime = createRuntime();
  const original = item();
  runtime.seed([original], true, 'e-123');
  const owner = runtime.page([original]);
  const observer = runtime.page([original]);
  const thirdView = runtime.page([original]);

  owner.pauseDownloadItem(original);
  for (const page of [owner, observer, thirdView]) {
    assert.equal(page.isDownloadKeyCancelled('e-123'), true);
    assert.equal(page.currentDownloadRunGeneration('e-123'), 1);
    assert.equal(page.downloadRunGenerations.get('e-123'), 1);
    assert.equal(page.downloadStartRequestedKeys.has('e-123'), false);
  }

  observer.startDownloadItem(original);
  for (const page of [owner, observer, thirdView, runtime.page([original])]) {
    assert.equal(page.isDownloadKeyCancelled('e-123'), false, 'The former owner must allow the resumed run');
    assert.equal(page.downloadCancelKeys.has('e-123'), false);
    assert.equal(page.currentDownloadRunGeneration('e-123'), 2);
    assert.equal(page.downloadRunGenerations.get('e-123'), 2);
    assert.equal(page.downloadStartRequestedKeys.has('e-123'), true);
    assert.equal(page.latestDownloadItem(original).status, 'waiting');
  }
  assert.equal(runtime.workerStarts.length, 1);
});

test('observer clearing an owner removal makes a re-added task visible in every existing and new view', () => {
  const runtime = createRuntime();
  const original = item();
  const otherSite = item({ site: 'ex' });
  runtime.seed([original, otherSite], true, 'e-123');
  const owner = runtime.page([original, otherSite]);
  const observer = runtime.page([original, otherSite]);
  const thirdView = runtime.page([original, otherSite]);
  owner.markDownloadKeyRemoved('e-123');
  owner.markDownloadKeyRemoved('ex-123');
  for (const page of [owner, observer, thirdView]) {
    assert.equal(page.isDownloadKeyRemoved('e-123'), true);
    assert.equal(page.filterRemovedDownloadItems([original]).length, 0);
  }

  observer.clearDownloadKeyRemoved('e-123');
  const readded = item({ status: 'waiting', downloaded: 0, lastAction: 'new task' });
  observer.replaceDownloadItem(readded);
  for (const page of [owner, observer, thirdView, runtime.page([original, otherSite])]) {
    assert.equal(page.isDownloadKeyRemoved('e-123'), false, 'The former owner must not retain a private removal flag');
    assert.equal(page.downloadRemovedKeys.has('e-123'), false);
    assert.equal(page.filterRemovedDownloadItems([readded]).length, 1);
    assert.equal(page.findDownloadItemByKey('e-123').lastAction, 'new task');
    assert.equal(page.findDownloadItemByKey('e-123').downloaded, 0);
    assert.equal(page.isDownloadKeyRemoved('ex-123'), true, 'Clearing one site must not clear the same gid on another site');
  }
});

test('a progress update from a stale observer cannot replace other tasks with its old local snapshot', () => {
  const runtime = createRuntime();
  const staleA = item();
  const staleB = item({ gid: 456, downloaded: 2 });
  runtime.seed([{ ...staleA, downloaded: 70 }, staleB], true, 'e-456');
  const observer = runtime.page([staleA, staleB]);
  observer.updateDownloadProgress(staleB, 'downloading', 35, 100, 0, 'page 35', 35,
    4096, 30, staleB.downloadDir, '', []);
  assert.equal(observer.latestDownloadItem(staleA).downloaded, 70);
  assert.equal(observer.latestDownloadItem(staleB).downloaded, 35);
});

test('an initialized empty shared snapshot cannot resurrect old local or AppStorage tasks', () => {
  const runtime = createRuntime();
  const stale = item();
  runtime.seed([], false, '');
  runtime.storage.set('download_runtime_items_snapshot', JSON.stringify([stale]));
  const observer = runtime.page([stale]);
  assert.equal(observer.downloadItemsSource().length, 0);
  assert.equal(observer.findDownloadItemByKey('e-123'), undefined);
});

test('page transfer fractions are shared across views and clearing one task leaves another intact', () => {
  const runtime = createRuntime();
  const owner = runtime.page();
  const observer = runtime.page();
  const first = item();
  const second = item({ site: 'ex' });
  owner.updateDownloadPageTransferFraction(first, 0, 0.3);
  owner.updateDownloadPageTransferFraction(first, 1, 0.4);
  observer.updateDownloadPageTransferFraction(second, 0, 0.2);
  assert.equal(observer.downloadPageTransferFractionSum(first), 0.7);
  assert.equal(owner.downloadPageTransferFractionSum(second), 0.2);
  observer.clearDownloadPageTransferFraction(first, 0);
  assert.equal(owner.downloadPageTransferFractionSum(first), 0.4);
  observer.clearDownloadTransferProgress(first);
  assert.equal(owner.downloadPageTransferFractionSum(first), 0);
  assert.equal(owner.downloadPageTransferFractionSum(second), 0.2);
});

test('repeated pause and continue requests do not restart an already applied control transition', () => {
  const runtime = createRuntime();
  const original = item();
  runtime.seed([original], true, 'e-123');
  const observer = runtime.page([original]);
  observer.pauseDownloadItem(original);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 1);
  observer.pauseDownloadItem(original);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 1);
  observer.startDownloadItem(original);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 2);
  assert.equal(observer.isDownloadItemQueued(observer.latestDownloadItem(original)), true);
  observer.startDownloadItem(original);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 2);
  assert.equal(runtime.workerStarts.length, 1);
});

test('start all includes interrupted records while preserving a real active and already queued task', () => {
  const runtime = createRuntime();
  const tasks = [
    item(), item({ gid: 456, status: 'waiting' }), item({ gid: 789 }),
    item({ gid: 800, status: 'failed' }), item({ gid: 900, status: 'paused' }),
    item({ gid: 999, status: 'complete', downloaded: 100 })
  ];
  runtime.seed(tasks, true, 'e-123', ['e-456'], ['e-456']);
  const observer = runtime.page(tasks.map((task) => ({ ...task, downloaded: 0 })));
  observer.startAllDownloads();
  assert.deepEqual(Array.from(observer.downloadItemsSource(), (task) => task.status),
    ['downloading', 'waiting', 'waiting', 'waiting', 'waiting', 'complete']);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 0);
  assert.equal(observer.currentDownloadRunGeneration('e-456'), 0);
  for (const key of ['e-789', 'e-800', 'e-900']) {
    assert.equal(observer.currentDownloadRunGeneration(key), 1);
    assert.equal(observer.isDownloadItemQueued(observer.findDownloadItemByKey(key)), true);
  }
  assert.equal(observer.findDownloadItemByKey('e-999').downloaded, 100);
});

test('pause all acts only on live active and queued tasks, leaving interrupted and completed records intact', () => {
  const runtime = createRuntime();
  const tasks = [item(), item({ gid: 456, status: 'waiting' }), item({ gid: 789 }),
    item({ gid: 999, status: 'complete', downloaded: 100 })];
  runtime.seed(tasks, true, 'e-123', ['e-456'], ['e-456']);
  const observer = runtime.page();
  observer.pauseAllDownloads();
  assert.deepEqual(Array.from(observer.downloadItemsSource(), (task) => task.status),
    ['paused', 'paused', 'downloading', 'complete']);
  assert.equal(observer.currentDownloadRunGeneration('e-123'), 1);
  assert.equal(observer.currentDownloadRunGeneration('e-456'), 1);
  assert.equal(observer.currentDownloadRunGeneration('e-789'), 0);
});

test('a later observer persistence version cancels an owner progress job still waiting in the shared queue', async () => {
  const runtime = createRuntime();
  const gate = deferred();
  const started = deferred();
  const committed = [];
  const dao = {
    async upsertDownloadItem(current) {
      if (current.gid === 999) {
        started.resolve();
        await gate.promise;
      }
      committed.push(current);
    }
  };
  const owner = runtime.page([], { realPersistence: true });
  const observer = runtime.page([], { realPersistence: true });
  owner.localDao = dao;
  observer.localDao = dao;
  owner.scheduleDownloadItemPersist(item({ gid: 999 }));
  await started.promise;
  owner.scheduleDownloadItemPersist(item({ downloaded: 60 }));
  observer.scheduleDownloadItemPersist(item({ downloaded: 60, status: 'paused' }));
  gate.resolve();
  await runtime.flushPersistence();
  assert.deepEqual(committed.map((current) => [current.gid, current.status]),
    [[999, 'downloading'], [123, 'paused']]);
});

test('an already in-flight old DB write completes before the newer observer pause write', async () => {
  const runtime = createRuntime();
  const gate = deferred();
  const started = deferred();
  const committed = [];
  const dao = {
    async upsertDownloadItem(current) {
      if (current.status === 'downloading') {
        started.resolve();
        await gate.promise;
      }
      committed.push(current);
    }
  };
  const owner = runtime.page([], { realPersistence: true });
  const observer = runtime.page([], { realPersistence: true });
  owner.localDao = dao;
  observer.localDao = dao;
  owner.scheduleDownloadItemPersist(item({ downloaded: 60 }));
  await started.promise;
  observer.scheduleDownloadItemPersist(item({ downloaded: 60, status: 'paused' }));
  gate.resolve();
  await runtime.flushPersistence();
  assert.deepEqual(committed.map((current) => current.status), ['downloading', 'paused']);
  assert.equal(committed.at(-1).downloaded, 60);
});

test('delete then immediate re-add invalidates an old pending write and commits the fresh record last', async () => {
  const runtime = createRuntime();
  const gate = deferred();
  const started = deferred();
  const events = [];
  const dao = {
    async upsertDownloadItem(current) {
      if (current.gid === 999) {
        started.resolve();
        await gate.promise;
      }
      events.push(['upsert', current.gid, current.status]);
    },
    async deleteDownloadItem(current) {
      events.push(['delete', current.gid]);
    }
  };
  const owner = runtime.page([], { realPersistence: true });
  const observer = runtime.page([], { realPersistence: true });
  owner.localDao = dao;
  observer.localDao = dao;
  owner.scheduleDownloadItemPersist(item({ gid: 999 }));
  await started.promise;
  owner.scheduleDownloadItemPersist(item({ downloaded: 60 }));
  observer.scheduleDownloadItemDelete(item());
  observer.clearDownloadKeyRemoved('e-123');
  observer.scheduleDownloadItemPersist(item({ downloaded: 0, status: 'waiting' }));
  gate.resolve();
  await runtime.flushPersistence();
  assert.deepEqual(events, [['upsert', 999, 'downloading'], ['delete', 123], ['upsert', 123, 'waiting']]);
});

test('adding a gallery to more than 80 tasks retains a running tail task and its cross-view controls', () => {
  const runtime = createRuntime();
  const active = item({ gid: 9000, downloaded: 61 });
  const tasks = [
    ...Array.from({ length: 81 }, (_, index) => item({ gid: index + 1, status: 'paused' })),
    active
  ];
  runtime.seed(tasks, true, 'e-9000');
  const owner = runtime.page(tasks);
  const observer = runtime.page([active]);
  let destroyed = 0;
  owner.registerDownloadActiveRequest('e-9000', { destroy: () => destroyed++ });
  observer.addGalleryDownload(item({ gid: 10000 }), 'compressed');

  assert.equal(owner.downloadItemsSource().length, tasks.length + 1);
  assert.equal(owner.downloadItemsSource().at(-1).gid, active.gid);
  assert.equal(owner.latestDownloadItem(active).downloaded, 61);
  assert.equal(owner.isDownloadItemRunning(owner.latestDownloadItem(active)), true);
  assert.equal(owner.shouldStopDownload(active, 0), false, 'Adding a task must not silently stop the existing worker');
  assert.equal(JSON.parse(runtime.preferences.get('download_items')).length, tasks.length + 1);

  observer.pauseDownloadItem(active);
  assert.equal(destroyed, 1);
  assert.equal(owner.latestDownloadItem(active).status, 'paused');
  assert.equal(owner.shouldStopDownload(active, 0), true);
  owner.startDownloadItem(active);
  assert.equal(observer.latestDownloadItem(active).status, 'waiting');
  assert.equal(observer.isDownloadItemQueued(observer.latestDownloadItem(active)), true);
  assert.equal(observer.isDownloadKeyCancelled('e-9000'), false);
  assert.equal(observer.currentDownloadRunGeneration('e-9000'), 2);
  assert.equal(owner.downloadItemsSource().length, tasks.length + 1);
});

test('CSV exports only portable online tasks and never substitutes a local cover path', () => {
  const runtime = createRuntime();
  const page = runtime.page();
  const local = item({ gid: 1, token: 'offline', status: 'complete', title: 'Private book',
    cover: 'file:///storage/Private%20book/1.jpg' });
  const online = item({ gid: 2, cover: 'https://images.example/2.jpg?size=small' });
  const cached = item({ gid: 3, cover: '/storage/Private book/3.jpg' });
  runtime.seed([local, online, cached], false, '');
  page.exportDownloadCsv();
  const csv = page.downloadImportExportText;
  assert.doesNotMatch(csv, /offline|Private|storage/);
  const rows = csv.split('\n').map(line => line.split(','));
  assert.deepEqual(rows.map(row => row[0]), ['gid', '2', '3']);
  assert.ok(rows.every(row => row.length === 20));
  assert.equal(rows[1][4], online.cover);
  assert.equal(rows[2][4], '');
  assert.match(runtime.toasts.at(-1), /CBZ/);
  assert.equal(page.findDownloadItem(1, 'e').cover, local.cover);
  assert.equal(page.findDownloadItem(3, 'e').cover, cached.cover);
  runtime.seed([local], false, '');
  page.exportDownloadCsv();
  assert.equal(page.downloadImportExportText, csv.split('\n')[0]);
});

test('legacy CSV skips offline books, drops local covers and keeps online tasks transferable', () => {
  const runtime = createRuntime();
  const page = runtime.page();
  page.siteMode = 'e';
  const row = (gid, token, cover) => [
    gid, token, 'Imported', '', cover, 'Manga', '', '', 4, 'false', 'ja', '[]', 0, 0, 0, 0, 0, -2, '', 42
  ].join(',');
  const offline = row(1, 'offline', 'file:///storage/Private%20book/1.jpg');
  page.downloadImportExportText = offline;
  page.importDownloadCsv();
  assert.equal(runtime.preferences.size, 0);
  assert.equal(runtime.persistence.length, 0);
  assert.match(runtime.toasts.at(-1), /CBZ/);
  page.downloadImportExportText = [
    offline, row(2, ' OFFLINE ', ''), row(3, 'abcde12345', 'file:///storage/3.jpg'),
    row(4, 'abcde12345', '/storage/4.jpg'), row(5, 'abcde12345', 'datashare:///storage/5.jpg'),
    row(6, 'abcde12345', 'http://images.example/6.jpg')
  ].join('\r\n');
  page.importDownloadCsv();
  assert.equal(page.downloadItemsSource().length, 4);
  for (const gid of [3, 4, 5]) assert.equal(page.findDownloadItem(gid, 'e').cover, '');
  assert.equal(page.findDownloadItem(6, 'e').cover, 'http://images.example/6.jpg');
  assert.equal(runtime.workerStarts.length, 0);
  assert.doesNotMatch(runtime.preferences.get('download_items'), /offline|OFFLINE|storage/);
  assert.match(runtime.toasts.at(-1), /已导入 4 个下载.*已跳过本地书/);
});

test('CSV import beyond 120 tasks preserves the running tail, deduplicates each batch, and retains pause/continue', () => {
  const runtime = createRuntime();
  const active = item({ gid: 9000, downloaded: 72 });
  const tasks = [
    ...Array.from({ length: 125 }, (_, index) => item({ gid: index + 1, status: 'paused' })),
    active
  ];
  runtime.seed(tasks, true, 'e-9000');
  const owner = runtime.page(tasks);
  const observer = runtime.page([]);
  const csvLine = (gid, title) => [
    gid, 'csv-token', title, '', '', 'Manga', '', 'uploader', 4, '',
    'Japanese', '', '', '', '', '', '', '', '', 100
  ].join(',');
  observer.downloadImportExportText = [
    csvLine(10000, 'first'), csvLine(10000, 'duplicate'),
    csvLine(10001, 'second'), csvLine(active.gid, 'must keep existing')
  ].join('\n');
  observer.importDownloadCsv();

  const merged = owner.downloadItemsSource();
  assert.equal(merged.length, tasks.length + 2);
  assert.equal(merged.filter((current) => current.gid === 10000).length, 1);
  assert.equal(owner.findDownloadItemByKey('e-10000').title, 'first');
  assert.equal(merged.at(-1).gid, active.gid);
  assert.equal(owner.latestDownloadItem(active).downloaded, 72);
  assert.equal(owner.latestDownloadItem(active).title, active.title);
  assert.equal(owner.isDownloadItemRunning(owner.latestDownloadItem(active)), true);
  assert.equal(owner.shouldStopDownload(active, 0), false);
  assert.equal(runtime.toasts.at(-1), '已导入 2 个下载');
  assert.equal(JSON.parse(runtime.preferences.get('download_items')).length, tasks.length + 2);

  observer.pauseDownloadItem(active);
  assert.equal(owner.latestDownloadItem(active).status, 'paused');
  owner.startDownloadItem(active);
  assert.equal(observer.latestDownloadItem(active).status, 'waiting');
  assert.equal(observer.isDownloadItemQueued(observer.latestDownloadItem(active)), true);
  assert.equal(observer.latestDownloadItem(active).downloaded, 72);
  assert.equal(observer.currentDownloadRunGeneration('e-9000'), 2);
  assert.equal(owner.downloadItemsSource().length, tasks.length + 2);
});

test('the production preferences parser restores every task in a queue beyond the former caps', () => {
  const runtime = createRuntime();
  const tasks = Array.from({ length: 261 }, (_, index) => item({
    gid: index + 1, status: 'paused', downloaded: index % 100,
    downloadDir: `/public/e-${index + 1}`,
    pageErrors: [{ page: 80, message: 'retry this page', updatedAt: 'before restart' }]
  }));
  const parsed = runtime.page().parseDownloadItems(JSON.stringify(tasks));
  assert.equal(parsed.length, tasks.length);
  assert.deepEqual(Array.from(parsed, (current) => current.gid), tasks.map((current) => current.gid));
  assert.equal(parsed.at(-1).downloaded, tasks.at(-1).downloaded);
  assert.equal(parsed.at(-1).downloadDir, tasks.at(-1).downloadDir);
  assert.equal(parsed.at(-1).pageErrors[0].message, 'retry this page');
});

test('reopening the download page after Continue shows live task details through completion', async () => {
  const runtime = createRuntime();
  const interrupted = item({ status: 'paused', pages: 2, total: 2, downloaded: 0,
    lastAction: '下载中断，点继续恢复' });
  runtime.seed([interrupted], false, '');
  const owner = runtime.page([], { rejectDetachedState: true });
  const production = Object.getPrototypeOf(owner);
  const firstPage = deferred();
  const finish = deferred();
  const progressSaved = deferred();
  let completion;
  owner.ensureDownloadWorker = production.ensureDownloadWorker;
  owner.runDownloadWorker = (context) => { completion = production.runDownloadWorker.call(owner, context); };
  owner.runGalleryDownload = async (task) => {
    await firstPage.promise;
    owner.updateDownloadProgress(task, 'downloading', 1, 2, 0, '已下载第 1 页', 1, 100, 1, task.downloadDir, '', []);
    progressSaved.resolve();
    await finish.promise;
    owner.updateDownloadProgress(task, 'complete', 2, 2, 0, '下载完成', 2, 0, 0, task.downloadDir, '', []);
  };
  owner.startDownloadItem(interrupted);
  assert.equal(runtime.storage.get('download_runtime_worker_running'), true);
  owner.downloadPageDetached = true;
  const reopened = runtime.page([interrupted]);
  assert.notEqual(Object.getPrototypeOf(owner), Object.getPrototypeOf(reopened));
  firstPage.resolve();
  await Promise.race([progressSaved.promise, completion]);
  const active = reopened.findDownloadItemByKey('e-123');
  assert.equal(reopened.isDownloadItemRunning(active), true);
  assert.equal(reopened.downloadItemStatusLabel(active), '下载中');
  assert.equal(active.lastAction, '已下载第 1 页');
  assert.equal(active.error, '');
  assert.equal(active.downloaded, 1);
  finish.resolve();
  await completion;
  const reentered = runtime.page([interrupted]);
  const completed = reentered.findDownloadItemByKey('e-123');
  assert.equal(completed.status, 'complete');
  assert.equal(reentered.downloadItemStatusLabel(completed), '完成');
  assert.equal(completed.lastAction, '下载完成');
  assert.equal(completed.downloaded, 2);
  assert.equal(runtime.persistence.at(-1).status, 'complete');
  assert.equal(runtime.storage.get('download_runtime_worker_running'), false);
});

test('a worker exception records a retryable failure and continues with the next queued gallery', async () => {
  const runtime = createRuntime();
  runtime.seed([], false, '');
  const owner = runtime.page();
  const production = Object.getPrototypeOf(owner);
  const gate = deferred();
  let completion;
  owner.ensureDownloadWorker = production.ensureDownloadWorker;
  owner.updateDownloadStatePolling = () => {};
  owner.runDownloadWorker = (context) => { completion = production.runDownloadWorker.call(owner, context); };
  owner.runGalleryDownload = async (task) => {
    if (task.gid === 123) {
      await gate.promise;
      throw new Error('failed to prepare transfer');
    }
    owner.updateDownloadProgress(task, 'complete', 100, 100, 0, 'done', 100, 0, 0, task.downloadDir, '', []);
  };
  owner.addGalleryDownload(item(), 'compressed');
  owner.addGalleryDownload(item({ gid: 456 }), 'compressed');
  gate.resolve();
  await completion;
  const first = owner.findDownloadItemByKey('e-123');
  assert.equal(first.status, 'failed');
  assert.match(first.error, /failed to prepare transfer/);
  assert.equal(owner.findDownloadItemByKey('e-456').status, 'complete');
  assert.equal(runtime.storage.get('download_runtime_active_key'), '');
});
