import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { assertFineIntro, FineDialog, fineNotices } from './fine-notice-fixture.mjs';

const source = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = source('pages/Index');
const { FINE_DECLARATION } = fineNotices;
const handlers = ['restoreFineCreation', 'refreshFineCreation', 'trackFineCreation', 'openFineQueue', 'currentFine', 'fineAvailable', 'fineEnabled', 'fineRegions', 'setFineEnabled',
  'fineBusy', 'fineBase', 'fineUpdateAvailable', 'fineAlert', 'showFinePrompt', 'startFine', 'confirmFineLanguage', 'confirmFine',
  'fineActionLabel', 'fineActionSubtitle', 'requestFineTranslation', 'toggleReaderFine', 'openMyPage'].map(name => {
  const start = index.search(new RegExp('\\n  private (async )?' + name + '\\('));
  assert.ok(start > 0, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}).join('\n');
const plan = source('reader/translation/FinePlan').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const script = new vm.Script(stripTypeScriptTypes(plan + '\nclass Page {\n' + handlers + '\n}\n Page'));
const gallery = (gid = 100, extra = {}) => ({ gid, token: 'aabbccddee', pages: 10, title: 'Book', titleJpn: '原题',
  detailUrl: 'gallery-' + gid, language: '日语', tagGroups: [{ name: 'artist', tags: ['画家'] }],
  apiKey: 'site-secret', parentUrl: '', ...extra });
const translated = (record, enabled = true) => ({ id: 'old-' + record.gid, record, enabled,
  sheets: [{ regions: [{ text: '第一句' }] }] });

function fixture() {
  const state = { key: 'private-key', order: [], dialogs: [], tasks: [], jobs: [], routes: [], updates: [] };
  const Page = script.runInNewContext({
    MY_PAGE_FINE: 'fine', MY_PAGE_TRANSLATION: 'translation', IMMERSIVE_DIALOG_MATERIAL: {},
    FineDialog, ...fineNotices,
    fineUploadPlan: async (_record, _host, _base, context) => {
      state.context = context;
      return {count:state.groupEstimate ?? 1, files:state.files ?? false, waves:state.waves ?? false};
    },
    readFineService: async () => { state.order.push('key'); return {key:state.key, model:state.model ?? ''}; },
    fineModels: async key => {
      state.order.push('network');
      assert.equal(key, state.key);
      if (state.onCheck) return state.onCheck();
      return [{id:'grok-4.3', price:1.23, context:1000000}, {id:'grok-4.7', price:6, context:500000}];
    },
    fineKeyId: async () => 'fingerprint',
    fineJobs: {
      latest: (site, gid, token) => state.jobs.find(j => site === 'e' && j.record.gid === gid && j.record.token === token),
      busy: (_site, gid) => gid === state.busy,
      setEnabled(job, on) { job.enabled = on; },
      list() { return state.submitted ? [state.submitted] : []; },
      create(...args) {
        state.tasks.push(args);
        state.submitted = {id:'book', provider:'grok-batch', record:args[0], percent:0, state:'active', phase:'准备画廊', pending:[], submitted:0, reused:0};
        return 'book';
      }
    },
    EhUrl: { galleryDetail: (_, id) => 'gallery-' + id },
    NativeEhClient: { fetchGalleryDetail: async (site, summary) => {
      state.updates.push(summary.gid);
      return state.next ?? gallery(summary.gid, { pages: 12 });
    } }
  });
  const page = Object.assign(new Page(), {
    fineHost: {}, siteMode: 'e', nativeDetail: gallery(), nativeViewMode: 'detail', fineRevision: 1,
    updatePopupPageVisible: true, shouldShowAppLockOverlay: () => false,
    fineDownloadReady: () => state.downloaded !== false,
    requestFineDownload: record => { state.download = record; },
    toast() {}, refreshMangaModel() {}, refreshReaderInput() {},
    getUIContext: () => ({ showAlertDialog: dialog => { state.order.push('dialog'); state.dialogs.push(dialog); } }),
    downloadWorkerRunning: true,
    pushMyPageRoute: (id, title, tasks) => state.routes.push(tasks ? [id, title, tasks] : [id, title])
  });
  return { page, state };
}

test('the two entry points share key validation and never contact Grok Batch without credentials', async () => {
  for (const mode of ['detail', 'reader']) {
    const { page, state } = fixture();
    page.nativeViewMode = mode;
    state.key = '';
    await page.confirmFine(false);
    assert.deepEqual(state.order, ['key', 'dialog']);
    assert.match(state.dialogs[0].title, /API Key/);
    state.dialogs[0].buttons[1].action();
    if (mode === 'reader') assert.equal(page.readerTranslationPageVisible, true);
    else assert.deepEqual(state.routes, [['translation', '翻译服务']]);
    assert.equal(state.tasks.length, 0);
  }
});

test('Chinese and unknown languages prompt before download, credential lookup or paid work', async () => {
  const cases = [
    [['ZH', 'zh-Hans', 'zh_TW', ' Chinese TR ', '中文', '繁體中文'], '该画廊已经是中文，是否还要精翻？'],
    [['', '  ', 'Unknown', 'N/A', '-', '未知', '语言未知'], '请注意该画廊是否有可翻译内容。']
  ];
  for (const [languages, message] of cases) {
    for (const language of languages) {
      const { page, state } = fixture();
      page.nativeDetail.language = language;
      state.downloaded = false;
      const pending = page.confirmFine(false);
      page.startFine();
      assert.deepEqual(state.order, ['dialog'], language);
      assert.equal(state.download, undefined);
      const dialog = state.dialogs[0];
      assertFineIntro(dialog);
      assert.equal(dialog.hint, message);
      dialog.buttons[0].action();
      await pending;
      assert.equal(page.fineChecking, false);
      assert.equal(state.download, undefined);
      assert.deepEqual(state.tasks, []);
      const retry = page.confirmFine(false);
      state.dialogs[1].buttons[1].action();
      state.dialogs[1].onDidDisappear();
      await retry;
      assert.equal(state.download.gid, page.nativeDetail.gid);
      assert.deepEqual(state.order, ['dialog', 'dialog']);
    }
  }
});

test('a dismissed or stale language prompt cannot start a check, even from the reader', async () => {
  for (const reason of ['cancel', 'onDidDisappear', 'navigate', 'busy']) {
    const { page, state } = fixture();
    page.nativeViewMode = 'reader';
    page.nativeDetail.language = 'Chinese';
    const pending = page.confirmFine(false);
    const dialog = state.dialogs[0];
    if (reason === 'navigate') page.nativeDetail = gallery(201);
    else if (reason === 'busy') state.busy = page.nativeDetail.gid;
    else dialog[reason]();
    dialog.buttons[1].action();
    await pending;
    assert.deepEqual(state.order, ['dialog']);
    assert.equal(page.fineChecking, false);
  }
});

test('the latest edition determines the warning and continuing still requires final submission consent', async () => {
  const { page, state } = fixture();
  state.jobs.push(translated(page.nativeDetail));
  page.nativeDetail.newerVersion = { gid: 200, token: 'aabbccddee' };
  state.next = gallery(200, { language: 'ZH' });
  const pending = page.confirmFine(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.order, ['dialog']);
  assert.match(state.dialogs[0].hint, /已经是中文/);
  state.dialogs[0].buttons[1].action();
  await pending;
  assert.deepEqual(state.order, ['dialog', 'key', 'network', 'dialog']);
  assert.equal(state.dialogs[1].buttons[1].value, '更新精翻');
  assert.deepEqual(state.tasks, []);
});

test('network failure has a dedicated message and does not offer a paid submission', async () => {
  const { page, state } = fixture();
  state.onCheck = () => { throw new Error('无法连接 Grok Batch'); };
  await page.confirmFine(false);
  assert.deepEqual(state.order, ['key', 'network', 'dialog']);
  assert.equal(state.dialogs[0].message, '无法连接 Grok Batch');
  assert.doesNotMatch(JSON.stringify(state.dialogs), /确认提交|private-key|site-secret/);
  assert.equal(page.fineChecking, false);
});

test('positive confirmation only, with no late submission if the user leaves the gallery', async () => {
  const { page, state } = fixture();
  await page.confirmFine(false);
  const prompt = state.dialogs[0];
  assert.deepEqual(state.order, ['key', 'network', 'dialog']);
  assert.equal(prompt.buttons[1].value, '确认提交');
  assertFineIntro(prompt);
  assert.equal(prompt.buttons.length, 2);
  assert.equal(state.tasks.length, 0);
  prompt.buttons[0].action();
  assert.equal(state.tasks.length, 0);
  await page.confirmFine(false);
  page.nativeDetail = gallery(200);
  state.dialogs[1].buttons[1].action();
  assert.equal(state.tasks.length, 0);
  await page.confirmFine(false);
  state.dialogs[2].buttons[1].action();
  assert.equal(state.tasks.length, 1);
  const [record, background, fingerprint] = state.tasks[0];
  assert.equal(record.gid, 200);
  assert.equal(fingerprint, 'fingerprint');
  assert.equal(state.tasks[0][5], 'grok-4.7');
  assert.equal(state.tasks[0][7], false);
  assert.equal(state.tasks[0][8], 500000);
  assert.match(background, /画家/);
  assert.doesNotMatch(JSON.stringify(state.tasks), /site-secret|private-key/);
});

test('the selected model and context still apply without repeating model pricing in the dialog', async () => {
  const {page, state} = fixture();
  state.model = 'grok-4.3';
  await page.confirmFine(false);
  assert.doesNotMatch(state.dialogs[0].hint, /grok-4\.3|短上下文输出标准价/);
  assert.equal(state.context,1000000);
  state.dialogs[0].buttons[1].action();
  assert.equal(state.tasks[0][5], 'grok-4.3');
  assert.equal(state.tasks[0][8], 1000000);
});

test('a lost model permission blocks rather than silently switching prices or authorizing an upload', async () => {
  const {page, state} = fixture();
  state.model = 'grok-4.5';
  await page.confirmFine(false);
  assert.match(state.dialogs[0].title, /模型不可用/);
  assert.equal(state.dialogs[0].buttons[1].value, '翻译服务');
  assert.equal(state.context, undefined);
  assert.deepEqual(state.tasks,[]);
});

test('rapid taps and a stale network check cannot open a second dialog or charge another book', async () => {
  const { page, state } = fixture();
  state.onCheck = () => { page.nativeDetail = gallery(101); };
  const pending = page.confirmFine(false);
  page.startFine();
  await pending;
  assert.deepEqual(state.order, ['key', 'network']);
  assert.equal(state.tasks.length, 0);
});

test('the detail tile follows job state and goes directly to the translation tab when busy', () => {
  const { page, state } = fixture();
  const labels = () => [page.fineActionLabel(), page.fineActionSubtitle()];
  assert.deepEqual(labels(), ['精翻', '简体中文']);
  state.jobs.push(translated(page.nativeDetail, false));
  assert.deepEqual(labels(), ['重新精翻', '已完成']);
  page.nativeDetail.newerVersion = { gid: 200, token: 'aabbccddee' };
  assert.deepEqual(labels(), ['重新精翻', '有更新']);
  state.busy = 200;
  assert.deepEqual(labels(), ['精翻中', '查看任务']);
  page.requestFineTranslation();
  assert.deepEqual(state.routes, [['fine', '精翻', true]]);
  assert.deepEqual(state.order, []);
  assert.deepEqual(state.tasks, []);
});

test('new version uses its own record and original book as the incremental base', async () => {
  const { page, state } = fixture();
  const base = translated(page.nativeDetail);
  state.jobs.push(base);
  page.nativeDetail.newerVersion = { gid: 200, token: 'aabbccddee' };
  assert.equal(page.fineActionLabel(), '重新精翻');
  assert.equal(page.fineUpdateAvailable(), true);
  await page.confirmFine(true);
  assert.deepEqual(state.updates, [200]);
  assert.equal(state.dialogs[0].accept, '更新精翻');
  state.dialogs[0].buttons[1].action();
  const [target, , , origin, old] = state.tasks[0];
  assert.equal(target.gid, 200);
  assert.equal(origin, 100);
  assert.equal(old, base);
  assert.equal(page.nativeDetail.gid, 100);
  page.nativeDetail = gallery(200, { parentUrl: 'https://e-hentai.org/g/100/aabbccddee/' });
  assert.equal(page.fineActionLabel(), '重新精翻');
  assert.equal(page.fineAvailable(), false);
  state.busy = 200;
  page.requestFineTranslation();
  assert.deepEqual(state.routes, [['fine', '精翻', true]]);
});

test('an all-reused edition needs neither a charge nor file authorization', async () => {
  const { page, state } = fixture();
  const base = translated(page.nativeDetail);
  state.jobs.push(base);
  state.groupEstimate = 0;
  page.nativeDetail.newerVersion = { gid: 200, token: 'aabbccddee' };
  await page.confirmFine(true);
  const prompt = state.dialogs[0];
  assert.match(prompt.hint, /全部复用.*无需上传图片或付费/);
  assert.doesNotMatch(prompt.hint, /普通 API|Batch API|全书缩略图|按剧情拆分|JSONL|Grok Files|公开链接/);
  assert.ok(!prompt.hint.includes(FINE_DECLARATION));
  assert.equal(prompt.reuse, true);
  assert.equal(state.tasks.length, 0);
  prompt.buttons[1].action();
  assert.equal(state.tasks[0][4], base);
  assert.deepEqual(state.tasks[0].slice(6),[true,false,500000]);
});

test('a file-backed upload always requires informed consent even if just one request is estimated', async () => {
  for (const count of [1, 2, 4]) {
    const {page, state} = fixture();
    state.files = true;
    state.groupEstimate = count;
    state.waves = count > 2;
    await page.confirmFine(false);
    const prompt = state.dialogs[0];
    assertFineIntro(prompt);
    assert.equal(prompt.files, true);
    assert.match(fineNotices.FINE_PUBLIC_NOTICE, /公开链接.*持链接者可查看.*48 小时/);
    assert.equal(prompt.hint, '');
    prompt.buttons[0].action();
    assert.deepEqual(state.tasks, []);
    await page.confirmFine(false);
    state.dialogs[1].buttons[1].action();
    assert.deepEqual(state.tasks[0].slice(6), [false,true,500000]);
  }
});

test('a page count change hides stale regions and offers an incremental remap', () => {
  const { page, state } = fixture();
  state.jobs.push(translated(gallery(100, { pages: 9 })));
  assert.equal(page.fineAvailable(), false);
  assert.equal(page.fineRegions(0).length, 0);
  assert.equal(page.fineActionLabel(), '重新精翻');
  assert.equal(page.fineUpdateAvailable(), true);
});

test('per-gallery reader toggles stay independent and retranslation preserves the previous result', () => {
  const { page, state } = fixture();
  state.jobs.push(translated(gallery()), translated(gallery(101)));
  assert.equal(page.fineActionLabel(), '重新精翻');
  assert.equal(page.fineRegions(0)[0].text, '第一句');
  page.toggleReaderFine();
  assert.equal(page.fineRegions(0).length, 0);
  page.nativeDetail = gallery(101);
  assert.equal(page.fineEnabled(), true);
  page.nativeDetail = gallery();
  assert.equal(page.fineEnabled(), false);
  page.toggleReaderFine();
  assert.ok(page.fineEnabled());
  state.busy = 100;
  assert.equal(page.fineActionLabel(), '精翻中');
  assert.equal(page.fineRegions(0)[0].text, '第一句');
});

test('My shortcuts put fine translation after downloads and open the independent task list', () => {
  assert.match(index, /MyQuickEntry\('下载'[^\n]+\n\s+this\.MyQuickEntry\('精翻'[^\n]+'fine'/);
  assert.match(index, /MyControlRow\('翻译服务'/);
  assert.match(index, /case 'fine':\s+this\.openFineQueue\(\)/);
  assert.match(index, /this\.myPage === MY_PAGE_FINE && this\.hasVisibleNativeSubPage\(\)\) \{\s+this\.LibrarySection\(\)/);
  assert.match(index, /this\.myPage === MY_PAGE_FINE\) \{\s+FineQueueView\(/);
});

test('the download gate runs before key checks and is checked again when confirming', async () => {
  const { page, state } = fixture();
  state.downloaded = false;
  await page.confirmFine(false);
  assert.equal(state.download.gid, 100);
  assert.deepEqual(state.order, []);
  state.downloaded = true;
  await page.confirmFine(false);
  state.downloaded = false;
  state.dialogs[0].buttons[1].action();
  assert.match(state.dialogs[1].title, /下载状态/);
  assert.equal(state.tasks.length, 0);
});

test('creation remains modal through the last upload until a session ID is acknowledged', async () => {
  const { page, state } = fixture();
  await page.confirmFine(false);
  state.dialogs[0].buttons[1].action();
  const job = state.submitted;
  assert.equal(page.fineCreationId, job.id);
  job.phase = '整本可一次提交，准备图片';
  job.route = 'inline';
  page.refreshFineCreation();
  assert.equal(page.fineCreationPhase, job.phase);
  assert.equal(page.fineCreationId, job.id);
  assert.equal(state.dialogs.length, 1);
  job.percent = 98;
  job.pending = [{session:''}];
  job.submitted = job.record.pages;
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, job.id);
  assert.equal(page.fineCreationPercent, 98);
  assert.equal(state.dialogs.length, 1);
  job.pending[0].session = 'sess_cloud';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  assert.match(state.dialogs[1].message, /接收全部翻译请求.*可以退出.*云端排队.*我的 → 精翻/s);
  state.dialogs[1].buttons[1].action();
  assert.deepEqual(state.routes, [['fine', '精翻']]);
  assert.match(index, /onBackPress\(\): boolean \{\s+if \(this.fineCreationId\) return true/);
  const overlay = index.slice(index.indexOf('private FineCreationOverlay('),index.indexOf('private CurrentPrimarySection('));
  assert.match(overlay, /Progress\(\{ value: this.fineCreationPercent/);
  assert.match(overlay, /HitTestMode.Block/);
  assert.doesNotMatch(overlay, /Button\(/);
});

test('a file upload stays modal until batch creation, and reports import separately from request acceptance', async () => {
  const {page, state} = fixture();
  await page.confirmFine(false);
  state.dialogs[0].buttons[1].action();
  const job = state.submitted;
  job.fileBatch = {requestId:'request', name:'name', fileId:'cloud-file'};
  job.phase = '正在创建文件批次';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, job.id);
  assert.equal(state.dialogs.length, 1);
  Object.assign(job, {batchId:'cloud', submitted:job.record.pages, pending:[{session:'cloud'}]});
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  assert.match(state.dialogs[1].message, /已创建文件批次.*正在导入翻译请求.*可以退出.*云端排队.*我的 → 精翻/s);
  assert.doesNotMatch(state.dialogs[1].message, /已接收全部翻译请求|cloud-file/);
});

test('an over-limit gallery can wait between waves and reopens the modal while uploading subsequent pages', async () => {
  const {page, state} = fixture();
  Object.assign(state, {files:true, groupEstimate:5, waves:true});
  await page.confirmFine(false);
  state.dialogs[0].buttons[1].action();
  const job = state.submitted;
  job.route = 'files';
  job.phase = '正在上传图片';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, job.id);
  assert.equal(state.dialogs.length, 1);
  Object.assign(job, {waitingWave:true, submitted:5, pending:[{session:'batch-1'}]});
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  const prompt = state.dialogs[1];
  assert.equal(prompt.title, '已提交部分页面');
  assert.match(prompt.message, /当前批次已提交.*暂时退出.*批次到期前.*收取结果后.*上传其余页面.*前台.*云端排队.*我的 → 精翻/s);
  assert.doesNotMatch(prompt.message, /已接收全部翻译请求/);
  prompt.buttons[1].action();
  assert.deepEqual(state.routes, [['fine', '精翻']]);
  page.nativeViewMode = 'list';
  page.myPage = 'fine';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  job.waitingWave = false;
  job.phase = '直传 Grok Batch';
  page.refreshFineCreation();
  job.pending = [{session:''}];
  job.submitted = job.record.pages;
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, job.id);
  job.pending[0].session = 'ok';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  assert.equal(state.dialogs.length, 3);
  assert.match(state.dialogs[2].message, /已接收全部翻译请求/);
});

test('an upload using Grok Files does not announce success before the final request is acknowledged', async () => {
  for (const session of ['', 'ok']) {
    const {page, state} = fixture();
    await page.confirmFine(false);
    state.dialogs[0].buttons[1].action();
    Object.assign(state.submitted, {route:'files', submitted:8, reused:2, pending:[{session}]});
    page.refreshFineCreation();
    assert.equal(page.fineCreationId, session ? '' : state.submitted.id);
    if (session) assert.match(state.dialogs[1].message, /已接收全部翻译请求/);
    else assert.equal(state.dialogs.length, 1);
  }
});

test('upload errors dismiss the modal and show the recovery route without claiming success', async () => {
  const { page, state } = fixture();
  await page.confirmFine(false);
  state.dialogs[0].buttons[1].action();
  state.submitted.state = 'failed';
  state.submitted.route = 'files';
  state.submitted.error = '网络中断';
  page.refreshFineCreation();
  assert.equal(page.fineCreationId, '');
  assert.match(state.dialogs[1].message, /网络中断.*\n.*重试/);
  assert.doesNotMatch(state.dialogs[1].title, /已创建/);
});

test('a completed but refused turn cannot reopen creation or show an upload-retry dialog', () => {
  const {page,state} = fixture();
  page.nativeViewMode = 'list';
  page.myPage = 'fine';
  page.fineCreationId = '';
  state.submitted = {id:'done-turn', provider:'grok-batch', state:'active', error:'模型拒绝了本次翻译请求，已保留原图',
    pending:[], submitted:0, reused:0, record:gallery()};
  page.refreshFineCreation();
  assert.equal(page.fineCreationId,'');
  state.submitted.state = 'failed';
  page.refreshFineCreation();
  assert.deepEqual(state.dialogs,[]);
});
