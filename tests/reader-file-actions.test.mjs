import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the reader command and export code together. The system pickers, image
// metadata and file handles are substitutes, with no user files or device access.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
const command = index.slice(index.indexOf('  private async readerPageCommand('), index.indexOf('  private refreshReaderInput('));
const files = read('reader/ReaderFiles').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const script = stripTypeScriptTypes(files + '\nnew class {\n' + command + '\n}()');
const cached = 'file:///cache/p.jpg';
const offline = 'file://docs/storage/Download/4.gif';
const album = 'file://media/Photo/100';
const document = 'file://docs/storage/Download/saved.gif';

function fixture({ uri = cached, result = [album], available = true, writeError = false } = {}) {
  const events = [], toasts = [];
  const page = vm.runInNewContext(script, {
    readerImagePath: url => url.replace(/^file:\/\/(docs)?/, ''),
    fileUri: { getUriFromPath: path => 'file://app' + path },
    image: { createImageSource: () => ({
      getImageInfo: async () => ({ mimeType: 'image/gif' }),
      release: async () => events.push('release image')
    }) },
    photoAccessHelper: {
      PhotoType: { IMAGE: 1 },
      getPhotoAccessHelper: () => ({
        async showAssetsCreationDialog([source], [config]) {
          events.push(['gallery', source, config.title, config.fileNameExtension, config.photoType]);
          return result;
        },
        async release() { events.push('release gallery'); }
      })
    },
    picker: { DocumentViewPicker: class {
      async save({ newFileNames }) { events.push(['file', ...newFileNames]); return result; }
    } },
    fileIo: {
      OpenMode: { WRITE_ONLY: 1, TRUNC: 2 },
      async access() { return available; },
      async open(dest, mode) { events.push(['open', dest, mode]); return { fd: 9 }; },
      async copyFile(source, fd) {
        events.push(['copy', source, fd]);
        if (writeError) throw new Error('write failed');
      },
      async close(handle) { events.push(['close', handle.fd]); }
    },
    canIUse: () => true,
    uniformTypeDescriptor: { UniformDataType: { IMAGE: 'image' } },
    systemShare: {
      SharedData: class { constructor(record) { events.push(['share', record.uri]); } },
      ShareController: class { async show() { events.push('show share'); } }
    }
  });
  Object.assign(page, {
    readerPageSheet: true, readerMarkedPage: 3, nativeReaderPage: { pageIndex: 4 },
    readerPreloader: { ready: i => i === 3 ? { displayUrl: uri } : undefined },
    uiAbilityContext: () => ({}), toast: message => toasts.push(message),
    readableErrorMessage: error => error.message
  });
  return { page, events, toasts };
}

test('gallery uses the pressed page in a spread and its actual format, even under a .jpg cache key', async () => {
  const { page, events, toasts } = fixture();
  await Promise.all([page.readerPageCommand('gallery'), page.readerPageCommand('file')]);
  assert.equal(page.readerPageSheet, false);
  assert.deepEqual(events, ['release image', ['gallery', 'file://app/cache/p.jpg', '第4页', 'gif', 1],
    ['open', album, 1], ['copy', '/cache/p.jpg', 9], ['close', 9], 'release gallery']);
  assert.deepEqual(toasts, ['已保存至图库']);
});

test('offline gallery export passes the public document URI and cleans up after failed writes', async () => {
  const { page, events, toasts } = fixture({ uri: offline, writeError: true });
  await page.readerPageCommand('gallery');
  assert.deepEqual(events[1], ['gallery', offline, '第4页', 'gif', 1]);
  assert.deepEqual(events.slice(-3), [['copy', '/storage/Download/4.gif', 9], ['close', 9], 'release gallery']);
  assert.deepEqual(toasts, ['write failed']);
});

test('file export keeps the document picker, original extension and truncating write', async () => {
  const { page, events, toasts } = fixture({ uri: offline, result: [document] });
  await page.readerPageCommand('file');
  assert.deepEqual(events, [['file', '第4页.gif'], ['open', document, 3],
    ['copy', '/storage/Download/4.gif', 9], ['close', 9]]);
  assert.deepEqual(toasts, ['已保存至文件']);
});

test('cancelling either picker exits quietly without opening a destination', async () => {
  for (const action of ['file', 'gallery']) {
    const { page, events, toasts } = fixture({ result: [] });
    await page.readerPageCommand(action);
    assert.deepEqual(toasts, []);
    assert.ok(!events.some(e => e[0] === 'open'));
    if (action === 'gallery') assert.equal(events.at(-1), 'release gallery');
  }
});

test('unavailable pages, invalid gallery destinations and self-overwrite never start copying', async () => {
  for (const [action, options, reason] of [
    ['gallery', { available: false }, /加载完成/], ['gallery', { result: ['-2004'] }, /图库无法保存/],
    ['file', { uri: offline, result: [offline] }, /不同的保存位置/]
  ]) {
    const { page, events, toasts } = fixture(options);
    await page.readerPageCommand(action);
    assert.match(toasts[0], reason);
    assert.ok(!events.some(e => e[0] === 'open'));
  }
});

test('share still uses the system share panel and no picker or save message', async () => {
  const { page, events, toasts } = fixture({ uri: offline });
  await page.readerPageCommand('share');
  assert.deepEqual(events, [['share', offline], 'show share']);
  assert.deepEqual(toasts, []);
});
