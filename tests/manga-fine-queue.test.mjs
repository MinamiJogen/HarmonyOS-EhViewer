import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { assertFineIntro, FineDialog, fineNotices } from './fine-notice-fixture.mjs';

const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/FineQueueView.ets', import.meta.url), 'utf8');
const plan = readFileSync(new URL('../entry/src/main/ets/reader/translation/FinePlan.ets', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const index = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const billing = source.slice(source.indexOf('const BILLING_URL'), source.indexOf('@Component')).replace(/^export /gm, '');
function pageMethod(name) {
  const start = index.indexOf('  private ' + name + '(');
  assert.ok(start >= 0, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}
const methods = source.slice(source.indexOf('  private service('), source.indexOf('  @Builder'));
const actions = source.slice(source.indexOf('  private Actions('), source.indexOf('  private Card('))
  .replace(/Row\(.+\) \{/, '{').replace("}.width('100%');", '}').replace('@Builder', '');
const script = new vm.Script(stripTypeScriptTypes(plan + '\nnew class { ' + pageMethod('selectInitialFineView') + methods + actions + ' }'));

function assertSubmission(dialog, action, files = false) {
  assertFineIntro(dialog);
  const operation = dialog.hint;
  assert.match(operation, action);
  assert.doesNotMatch(operation, /\n|JSONL|声明|标签|预读|分组翻译/);
  assert.equal(dialog.files, files);
}

function job(id, state = 'active') {
  return {
    id, state, provider: 'grok-batch', record: { title: '测试画廊', pages: 10 }, pending: [], phase: '正在分组上传图片',
    error: '', submitted: 6, completed: 4, reused: 2, tokens: 0, usd: -1, missingCost: false
  };
}

function fixture(...jobs) {
  const calls = [], dialogs = [], actions = new Map();
  const fineJobs = {
    list: () => jobs.slice(),
    canReplaceEmpty: job => job.replace === true,
    retryAbsent: (id, requestId, files) => calls.push(['retryAbsent', id, requestId, ...(files ? [true] : [])])
  };
  for (const method of ['pause', 'resume', 'stop', 'refresh', 'remove', 'resubmit', 'recoverRead']) {
    fineJobs[method] = (id,files) => calls.push([method, id, ...(files ? [true] : [])]);
  }
  const view = script.runInNewContext({ fineJobs, IMMERSIVE_DIALOG_MATERIAL: {}, FineDialog, ...fineNotices });
  view.revision = 0;
  view.getUIContext = () => ({ showAlertDialog: dialog => dialogs.push(dialog) });
  view.Action = (label, destructive, action) => actions.set(label, action);
  view.selectInitialFineView();
  view.active = view.fineViewSelectedIndexes[0] === 1;
  const render = row => {
    actions.clear();
    view.Actions(row);
    return [...actions.keys()];
  };
  return { view, calls, actions, dialogs, render };
}

function navigationFixture() {
  const handlers = ['shouldShowDownloadTitleSegment', 'activeNavigationScrollers', 'shouldShowDownloadNavigationMenu',
    'shouldShowFineNavigationMenu', 'fineNavigationMenuContent', 'currentBackTitleBarMenuContent',
    'currentNavigationMenuContent', 'emptyNavigationMenuContent'].map(pageMethod).join('\n');
  const page = vm.runInNewContext(stripTypeScriptTypes(billing + '\nnew class { ' + handlers + ' }'), {
    NAV_HOME:'home', NAV_LIBRARY:'library', NAV_SEARCH:'search', NAV_SETTINGS:'settings',
    MY_PAGE_DOWNLOADS:'downloads', MY_PAGE_FINE:'fine', $r: name => name
  });
  const links = [], toasts = [];
  const host = { startAbility: async want => links.push(want) };
  Object.assign(page, {
    activeSection:'settings', myPage:'fine', nativeViewMode:'list',
    fineShelfScroller:'shelf', fineTaskScroller:'queue', settingsScroller:'settings',
    hasVisibleNativeSubPage() { return this.detail; },
    showingSplitDetail:() => false, currentNativeSubPageScroller:() => 'detail',
    shouldShowFavoriteNavigationMenu:() => false, shouldShowHistoryNavigationMenu:() => false,
    neutralTitleBarMenuSymbol:icon => icon,
    getUIContext:() => ({ getHostContext:() => host, getPromptAction:() => ({ showToast:x => toasts.push(x.message) }) })
  });
  return { page, links, toasts, host };
}

test('key recovery asks for a scoped read without authorizing a submission', () => {
  const item = {...job('batch-read','failed'), submitted:8, pending:[{session:'original',indices:[4,5,6,7]}],
    error:'未找到 Grok API Key',batchId:'original'};
  const {view,dialogs,calls} = fixture(item);
  assert.match(view.status(item), /查收暂停/);
  view.recoverRead(item);
  assert.match(dialogs[0].message, /同一 Grok 团队.*原批次和请求编号.*不会重新上传、创建或取消/);
  assert.deepEqual(calls,[]);
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls,[['recoverRead','batch-read']]);
  item.batchId = 'replaced';
  dialogs[0].buttons[1].action();
  assert.equal(calls.length,1);
});

test('fine translation opens on the shelf unless the download menu explicitly links to tasks', () => {
  const pending = job('p'), done = job('d', 'done'), stopped = job('c', 'cancelled'), failed = job('f', 'failed');
  const { view } = fixture(stopped, pending, done, failed);
  assert.equal(view.fineViewSelectedIndexes[0], 0);
  assert.deepEqual(view.rows(1).map(x => x.id), ['d']);
  assert.equal(fixture(pending).view.fineViewSelectedIndexes[0], 0);
  assert.equal(fixture().view.fineViewSelectedIndexes[0], 0);
  view.fineViewSelectedIndexes = [1];
  view.active = true;
  assert.deepEqual(view.rows(1).map(x => x.id), ['p', 'f', 'c']);
  view.selectInitialFineView();
  assert.equal(view.fineViewSelectedIndexes[0], 0);
  view.selectInitialFineView(true);
  assert.equal(view.fineViewSelectedIndexes[0], 1);
  assert.match(index, /this\.selectInitialFineView\(readRouteString\(params, 'fineTasks'\) === '1'\)/);
  assert.match(index, /const FINE_VIEW_SEGMENT_BUTTONS[^\n]*\n\s*\{ text: '已精翻' \},\s*\{ text: '精翻中' \}/);
  assert.doesNotMatch(source, /this\.Billing\(|BillingNote|已完成 .* 本|用量和费用仅统计|余额与账单/);
});

test('the HDS title owns both tab controls and follows the visible fine translation scroller', () => {
  const { page } = navigationFixture();
  for (const selected of [0,1,0,1]) {
    page.fineViewSelectedIndexes = [selected];
    assert.equal(page.shouldShowDownloadTitleSegment(),true);
    assert.deepEqual(Array.from(page.activeNavigationScrollers()),[selected ? 'queue' : 'shelf']);
  }
  page.detail=true;
  assert.equal(page.shouldShowDownloadTitleSegment(),false);
  assert.deepEqual(Array.from(page.activeNavigationScrollers()),['detail']);
  page.detail=false;
  page.myPage='settings';
  assert.equal(page.shouldShowDownloadTitleSegment(),false);
  assert.deepEqual(Array.from(page.activeNavigationScrollers()),['settings']);
  assert.match(index,/selectedIndexes: \$fineViewSelectedIndexes, enableStateAnimation: true/);
  assert.match(source, /QueuePager\(\{\s*active: this\.active,\s*onSwitch: this\.onSwitch,/);
  assert.match(source, /shelf: .*this\.CompletedPage\(\)/);
  assert.match(source, /tasks: .*this\.ActivePage\(\)/);
  assert.match(source, /查看已精翻画廊[\s\S]*?this\.onSwitch\(false\)/);
  assert.doesNotMatch(source,/SegmentButton\(|ContentTransition\(|\.padding\(\{ top: this\.contentTopInset/);
  for (const pattern of [/\.contentStartOffset\(this\.contentTopInset\)/g,
    /\.contentEndOffset\(this\.contentBottomInset \+ DOWNLOAD_BOTTOM_GAP\)/g,
    /\.width\(this\.contentWidth\)\.height\('100%'\)/g]) assert.equal((source.match(pattern) ?? []).length, 2);
});

test('cloud progress never counts an upload as a completed page and omits cancelled and done jobs', () => {
  const uploading = {...job('a'),percent:75}, waiting = {...job('b'),submitted:14,record:{pages:16},completed:3};
  const {view} = fixture(uploading,waiting,job('past','done'),job('removed','cancelled'));
  assert.equal(view.percent(uploading),75);
  assert.equal(view.percent(waiting),9);
  assert.equal(view.totalLabel(),'2 个任务 · 共 26 页\n已翻译 7 页 · 已嵌字 0 页');
  assert.equal(view.percent(),13);
  uploading.state='cancelled';
  assert.equal(view.totalLabel(),'1 个任务 · 共 16 页\n已翻译 3 页 · 已嵌字 0 页');
  waiting.state='done';
  assert.equal(view.activeJobs().length,0);
  assert.equal(view.percent(),0);
});

function lettering(id) {
  return { ...job(id), batchId:'batch', completed:10, lettered:0, submitted:8,
    sheets:Array.from({length:10}, ()=>({done:true,regions:[]})),
    percent:100, expiresAt:Date.now()+60000, cloud:{total:1,pending:0,checkedAt:Date.now()} };
}

test('receiving all pages reaches halfway, and only committed lettering moves the book to the shelf', () => {
  const item = lettering('local');
  const {view,render,actions,calls} = fixture(item);
  assert.equal(view.status(item),'正在本地嵌字');
  assert.equal(view.expiry(item),'');
  assert.equal(view.cloudProgress(item),'');
  assert.equal(view.uploadPercent(item),-1);
  assert.equal(view.percent(item),50);
  assert.equal(view.percent(),50);
  assert.match(view.stageNote(item),/逐页保存.*下次打开会自动继续/);
  assert.deepEqual(render(item),['暂停','终止']);
  assert.deepEqual(view.rows(1,false),[]);
  assert.deepEqual(view.rows(1,true),[item]);
  item.lettered=3;
  assert.equal(view.percent(view.live(item)),65);
  assert.equal(view.percent(),65);
  assert.equal(view.progress(view.live(item)),'已翻译 10 页 · 已嵌字 3 / 10 页');
  assert.equal(view.totalLabel(),'1 个任务 · 共 10 页\n已翻译 10 页 · 已嵌字 3 页');
  actions.get('暂停')();
  assert.deepEqual(calls,[['pause','local']]);
  item.lettered=10;
  assert.equal(view.percent(item),99);
  assert.equal(view.percent(),99);
  item.state='done';
  assert.equal(view.percent(item),100);
  assert.deepEqual(view.rows(1,true),[]);
  assert.deepEqual(view.rows(1,false),[item]);
});

test('paused and failed lettering recover locally without paid upload prompts, including fully reused galleries', () => {
  const item = { ...lettering('recover'), onlyReuse:true, submitted:0, reused:10, lettered:2, state:'paused' };
  const {view,render,actions,dialogs,calls} = fixture(item);
  assert.deepEqual(render(item),['继续','终止']);
  assert.equal(view.status(item),'已暂停嵌字');
  assert.match(view.stageNote(item),/点「继续」/);
  actions.get('继续')();
  item.state='failed';
  item.error='存储空间不足';
  assert.deepEqual(render(item),['重试','终止','移除']);
  assert.equal(view.status(item),'本地嵌字失败');
  assert.match(view.stageNote(item),/本地嵌字.*不会再次计费/);
  actions.get('重试')();
  assert.deepEqual(calls,[['resume','recover'],['resume','recover']]);
  assert.deepEqual(dialogs,[]);
  actions.get('终止')();
  actions.get('移除')();
  assert.match(dialogs[0].message,/停止本地嵌字.*原图/);
  assert.match(dialogs[1].message,/删除.*译文.*嵌字图层.*保留原图/);
  for (const dialog of dialogs) assert.doesNotMatch(dialog.message,/Grok|云端|计费|上传/);
});

test('local lettering suppresses old wave prompts and invalidates an open cloud cancellation', () => {
  const item = { ...lettering('changed'), completed:8, pending:[{indices:[8,9],session:'batch'}],
    route:'files',allowFiles:true,waitingWave:true };
  const {view,actions,render,dialogs,calls} = fixture(item);
  render(item);
  actions.get('终止')();
  Object.assign(item,{completed:10,pending:[]});
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls,[]);
  assert.deepEqual(render(item),['暂停','终止']);
  assert.equal(view.fileNotice(item),'');
  item.sheets[0].asset={id:'pending-delete'};
  assert.match(view.fileNotice(item),/尚未确认删除/);
});

test('a progress tick observes the in-place job while keeping both list and shelf keys stable', () => {
  const item = job('a');
  const {view} = fixture(item);
  let observations=0;
  Object.defineProperty(view,'revision',{get(){return ++observations;}});
  assert.equal(view.live(item),item);
  item.phase='上传完成';
  assert.equal(view.status(view.live(item)),'上传完成');
  assert.equal(observations,2);
  assert.equal((source.match(/\}, \(job: FineJob\) => job.id\);/g) ?? []).length,2);
  assert.match(source,/\.bindMenu\(this.CompletedMenu\(job\)/);
  assert.match(source,/MenuItem\(\{ content: '查看原始回复' \}\).*this\.showReplies\(job\)/);
  assert.match(source,/MenuItem\(\{ content: '移除…' \}\).*this\.remove\(job\)/);
});

test('batch expiry is shown in local time until the results are saved', () => {
  const item = job('remaining');
  const { view } = fixture(item);
  assert.equal(view.expiry(item), '');
  const original = view.expiry(item);
  item.batchId = 'batch-id';
  assert.equal(view.expiry(item), original);
  item.expiresAt = new Date(2099, 1, 28, 4, 8).getTime();
  assert.notEqual(view.expiry(item), original);
  assert.match(view.expiry(item), /2099\/2\/28 04:08.*到期前/);
  item.expiresAt = new Date(2000, 1, 28, 4, 8).getTime();
  assert.match(view.expiry(item), /已于 2000\/2\/28 04:08 到期/);
  item.state = 'done';
  assert.equal(view.expiry(item), '');
});

test('raw reply sheet opens locally, closes on lock and ignores stale cards', () => {
  const item = job('keep','failed');
  const {view,calls,dialogs} = fixture(item);
  const previous = view.live(item).replies?.length;
  assert.doesNotMatch(source, /textPreview|previewText|查看识别文字|OpenAI|Grok Build/);
  assert.equal(view.service(item), 'Grok Batch API');
  view.showReplies(item);
  assert.equal(view.replyVisible,true);
  assert.equal(view.replyJobId,'keep');
  item.replies = [{kind:'output_text',length:100}];
  assert.notEqual(view.live(item).replies?.length,previous);
  view.lockRequired = true;
  view.closeRepliesForLock();
  view.showReplies(item);
  assert.equal(view.replyVisible,false);
  view.lockRequired = false;
  view.showReplies(job('removed'));
  assert.equal(view.replyVisible,false);
  assert.deepEqual(calls,[]);
  assert.deepEqual(dialogs,[]);
  assert.match(source,/Button\('查看原始回复'\)/);
  assert.match(source,/\.bindSheet\(\$\$this.replyVisible, this.ReplySheet\(\)/);
});

test('pause stops later submissions, refresh replaces pause only after final cloud acknowledgement', () => {
  const item = job('abc');
  item.submitted = 8;
  item.pending = [{ session: 'ok', indices: [2, 3] }, { session: '', indices: [8, 9] }];
  const { view, calls, actions, render, dialogs } = fixture(item);
  const first = view.progress(view.live(item));
  assert.match(view.progress(item), /4 \/ 10 页 · 已提交 6 页 · 待确认 2 页 · 复用 2 页/);
  assert.equal(view.status(item), '正在分组上传图片');
  assert.deepEqual(render(item), ['暂停', '终止']);
  actions.get('暂停')();
  item.state = 'paused';
  assert.deepEqual(render(item), ['继续', '终止']);
  actions.get('继续')();
  assert.equal(calls.length, 1);
  assert.match(dialogs[0].message, /核对已提交的请求.*不会重新上传/);
  assert.ok(!dialogs[0].onAccept);
  dialogs[0].buttons[1].action();
  item.state = 'active';
  item.pending[1].session = 'ok-2';
  assert.notEqual(view.progress(view.live(item)), first);
  assert.match(view.progress(item), /已提交 8 页 · 复用 2 页/);
  assert.match(view.status(item), /已全部提交/);
  assert.deepEqual(render(item), ['刷新', '终止']);
  actions.get('刷新')();
  assert.deepEqual(calls, [['pause', 'abc'], ['resume', 'abc'], ['refresh', undefined]]);
});

test('continuing pending uploads shows only the four notices, but local reuse never does', () => {
  for (const onlyReuse of [true, false]) {
    const item = { ...job('paused', 'paused'), onlyReuse, submitted: 0 };
    const { actions, render, calls, dialogs } = fixture(item);
    render(item);
    actions.get('继续')();
    assert.equal(dialogs.length, 1);
    if (onlyReuse) assert.doesNotMatch(dialogs[0].message, /预读|Grok|声明/);
    else assertSubmission(dialogs[0], /核对后继续提交.*计费/);
    assert.deepEqual(calls, []);
    dialogs[0].buttons[1].action();
    assert.deepEqual(calls, [['resume', item.id]]);
  }
});

test('a Files upload can resume between waves, distinguishes the waiting and upload stages, and explains cleanup', () => {
  const item = { ...job('split'), submitted:4, completed:2, percent:25, phase:'正在上传图片',
    route:'files', allowFiles:true, waitingWave:true, sheets:[{asset:{id:'cloud',expiresAt:Date.now()+10000}}] };
  const {view,render,actions,calls,dialogs} = fixture(item);
  const first = view.progress(view.live(item));
  assert.match(view.status(item), /当前批次.*暂时退出/);
  assert.match(view.service(item), /Grok Files/);
  assert.match(view.fileNotice(item), /到期前打开应用.*收取结果后继续上传.*48 小时.*暂停或退出不会撤销/);
  assert.deepEqual(render(item), ['刷新','暂停','终止']);
  actions.get('刷新')();
  actions.get('终止')();
  assert.match(dialogs[0].message, /尝试取消.*计费.*删除 Grok Files.*公开链接到期后失效/);
  assert.ok(!dialogs[0].onAccept);
  dialogs[0].buttons[0].action();
  actions.get('暂停')();
  assert.deepEqual(calls, [['refresh',undefined],['pause','split']]);
  item.state = 'paused';
  assert.deepEqual(render(item), ['继续','终止']);
  actions.get('继续')();
  assertSubmission(dialogs[1], /查收后继续上传剩余页面.*可能计费/, true);
  dialogs[1].buttons[1].action();
  assert.deepEqual(calls.at(-1), ['resume','split',true]);
  item.state = 'active';
  item.waitingWave = false;
  assert.notEqual(view.progress(view.live(item)), first);
  assert.deepEqual(render(item), ['暂停','终止']);
  const second = view.percent(view.live(item));
  item.percent = 61;
  assert.notEqual(view.percent(view.live(item)), second);
  assert.equal(view.status(item), item.phase);
  assert.match(view.progress(item), /提交进度 61%/);
  item.submitted = 8;
  item.pending = [{session:'',indices:[2,3]}];
  assert.deepEqual(render(item), ['暂停','终止']);
  assert.doesNotMatch(view.status(item), /已全部提交/);
  item.pending[0].session = 'confirmed';
  assert.deepEqual(render(item), ['刷新','终止']);
  assert.match(view.status(item), /已全部提交/);
  assert.doesNotMatch(view.progress(item), /提交进度/);
  item.state = 'done';
  assert.match(view.fileNotice(item), /尚未确认删除/);
  render(item);
  actions.get('移除')();
  assert.match(dialogs[2].message, /不会撤销仍有效的公开链接/);
  const beforeCleanup = view.fileNotice(view.live(item));
  item.sheets[0].asset = undefined;
  assert.equal(view.fileNotice(item),'');
  assert.notEqual(view.fileNotice(view.live(item)), beforeCleanup);
});

test('a stale retry confirmation can never authorize an upgrade from inline to Files', () => {
  const item = { ...job('inline','failed'), error:'网络中断', route:'inline', allowFiles:false };
  const {view,render,actions,calls,dialogs} = fixture(item);
  render(item);
  actions.get('重试')();
  assertSubmission(dialogs[0], /核对后继续提交.*计费/);
  item.route = 'files';
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls, []);
  assert.equal(view.status(item), '待确认使用公开链接');
  render(item);
  actions.get('重试')();
  assertSubmission(dialogs[1], /核对后继续提交.*计费/, true);
  dialogs[1].buttons[0].action();
  assert.deepEqual(calls, []);
  actions.get('重试')();
  dialogs[2].buttons[1].action();
  assert.deepEqual(calls, [['resume',item.id,true]]);
});

test('missing Files uploads and paid re-submissions must disclose public access while read-only retries do not publish', () => {
  const item = { ...job('upload','failed'), route:'files',allowFiles:true,error:'需核对',
    submitted:8, pending:[{session:'',indices:[2,3],requestId:'request',unlisted:true}] };
  const {view,render,actions,dialogs,calls} = fixture(item);
  view.retryAbsent(item);
  assertSubmission(dialogs[0], /补传缺失的 2 页.*重复计费/, true);
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls[0], ['retryAbsent','upload','request',true]);
  item.pending[0].session = 'ok';
  render(item);
  actions.get('重新读取')();
  assert.deepEqual(calls[1], ['resume','upload']);
  assert.equal(dialogs.length,1);
  view.resubmit(item);
  assertSubmission(dialogs[1], /重新提交剩余 6 页.*再次计费/, true);
  dialogs[1].buttons[1].action();
  assert.deepEqual(calls[2], ['resubmit','upload',true]);
});

test('retry, stop and local removal require explicit confirmation and ignore stale prompts', () => {
  const item = job('failed', 'failed');
  item.error = '未收到云端回复';
  const { render, actions, dialogs, calls } = fixture(item);
  assert.deepEqual(render(item), ['重试', '终止', '移除']);
  for (const label of ['重试', '终止', '移除']) {
    actions.get(label)();
    const prompt = dialogs.at(-1);
    if (label === '重试') assertSubmission(prompt, /核对后继续提交.*计费/);
    else {
      assert.match(prompt.message, /计费/);
      assert.ok(!prompt.onAccept);
    }
    assert.equal(prompt.buttons[1].value, label);
    prompt.buttons[0].action();
  }
  assert.deepEqual(calls, []);
  assert.match(dialogs[1].message, /尝试取消.*待处理.*计费/);
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls, [], 'a late tap cannot accept a dismissed retry');
  actions.get('重试')();
  dialogs.at(-1).buttons[1].action();
  item.state = 'active';
  dialogs[1].buttons[1].action();
  dialogs[2].buttons[1].action();
  assert.deepEqual(calls, [['resume', 'failed']]);
  item.state = 'stopping';
  assert.deepEqual(render(item), ['终止', '移除']);
  actions.get('终止')();
  dialogs.at(-1).buttons[1].action();
  item.error = '';
  assert.deepEqual(render(item), []);
  item.state = 'cancelled';
  assert.deepEqual(render(item), ['移除']);
  actions.get('移除')();
  dialogs.at(-1).buttons[1].action();
  assert.deepEqual(calls.slice(1), [['stop', 'failed'], ['remove', 'failed']]);
});

test('a preserved receipt offers a read-only retry and includes provisional usage exactly once', () => {
  const item = job('existing', 'failed');
  item.error = '未收到完整的批次结果';
  item.submitted = 8;
  item.tokens = 100;
  item.usd = .06;
  item.pending = [{session:'paid', indices:[2,3], tokens:50, usd:.06}];
  const { render, actions, calls, dialogs, view } = fixture(item);
  assert.deepEqual(render(item), ['重新读取', '终止', '移除']);
  actions.get('重新读取')();
  assert.deepEqual(calls, [['resume','existing']]);
  assert.deepEqual(dialogs, []);
  assert.equal(view.usage(item), '150 tokens · 费用 $0.120000');
  assert.equal(view.usage(item), '150 tokens · 费用 $0.120000');
  assert.equal(item.tokens, 100);
  const key = view.usage(view.live(item));
  item.pending[0].tokens = 60;
  assert.notEqual(view.usage(view.live(item)), key);
  assert.equal(view.usage(item), '160 tokens · 费用 $0.120000');
  view.resubmit(item);
  assertSubmission(dialogs[0], /重新提交剩余 6 页.*再次计费/);
  dialogs[0].buttons[0].action();
  assert.equal(calls.length,1);
  dialogs[0].buttons[1].action();
  assert.equal(calls.length,1);
  view.resubmit(item);
  dialogs.at(-1).buttons[1].action();
  assert.deepEqual(calls[1], ['resubmit','existing']);
});

test('a confirmation for a previous batch cannot submit new requests on the replacement batch', () => {
  const item = { ...job('existing', 'failed'), batchId: 'batch-a', model: 'grok-4.3' };
  const { view, dialogs, calls } = fixture(item);
  assert.equal(view.service(item), 'Grok Batch API · grok-4.3');
  view.retry(item);
  item.batchId = 'batch-b';
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls, []);
});

test('a saved refusal shows the actual stage, warns against repeated charges and never retries automatically', () => {
  const item = job('rejected', 'failed');
  item.error = '模型拒绝了本次翻译请求，已保留原图';
  item.submitted = 0;
  const {view,render,actions,dialogs,calls} = fixture(item);
  assert.match(view.status(item),/已拒绝/);
  assert.doesNotMatch(view.progress(item),/已提交 0/);
  render(item);
  actions.get('重试')();
  assertSubmission(dialogs[0], /仍可能被拒绝.*产生费用/);
  assert.deepEqual(calls, []);
});

test('stored costs are shown exactly once even when a legacy task contains several kinds of replies', () => {
  const item = { ...job('stored', 'done'), tokens:101, usd:.012345,
    replies: [{kind:'output_text',length:120}, {kind:'overview',length:42}] };
  const {view} = fixture(item);
  assert.equal(view.usage(item), '101 tokens · 费用 $0.012345');
  assert.doesNotMatch(source, /预读|全书设定|waitingReading|job\.reading/);
});

test('Batch tasks display six decimal places, partial charges and missing figures', () => {
  const item = job('done', 'done');
  const { view, render } = fixture(item);
  assert.deepEqual(render(item), ['移除']);
  assert.equal(view.usage(item), '用量未返回 · 金额未返回');
  item.tokens = 120;
  assert.equal(view.usage(item), '120 tokens · 金额未返回');
  item.usd = 0.0000032;
  assert.equal(view.usage(item), '120 tokens · 费用 $0.000003');
  item.pending = [{ session: 'waiting', tokens: 100, indices: [1] }];
  assert.equal(view.usage(item), '220 tokens · 部分费用 $0.000003');
  item.pending[0].usd = 0.0000044;
  assert.equal(view.usage(item), '220 tokens · 费用 $0.000008');
  item.pending = [];
  item.tokens = 0;
  item.usd = 0;
  assert.equal(view.usage(item), '用量未返回 · 费用 $0.000000（仍可能计费）');
  item.usd = 1.2;
  item.missingCost = true;
  assert.equal(view.usage(item), '用量未返回 · 部分费用 $1.200000');
  item.reused = item.record.pages;
  item.submitted = 0;
  assert.match(view.usage(item), /全部复用/);
});

test('the title menu on both fine translation tabs opens the official billing page only on request', async () => {
  const { page, host, links, toasts } = navigationFixture();
  for (const selected of [0, 1]) {
    page.fineViewSelectedIndexes = [selected];
    for (const menu of [page.currentBackTitleBarMenuContent(), page.currentNavigationMenuContent()]) {
      assert.equal(menu.value.length, 1);
      assert.equal(menu.value[0].content.label, '余额与账单');
    }
  }
  assert.deepEqual(links, []);
  page.currentBackTitleBarMenuContent().value[0].content.action();
  assert.equal(links[0].uri, 'https://console.x.ai/team/default/billing');
  assert.doesNotMatch(billing, /platform\.openai\.com|grok\.com\/dashboard/);
  assert.equal(links[0].action, 'ohos.want.action.viewData');
  assert.deepEqual(Object.keys(links[0]).sort(), ['action', 'entities', 'uri']);
  host.startAbility = async () => { throw new Error('not available'); };
  page.currentNavigationMenuContent().value[0].content.action();
  // HDS handlers return void while the browser launch resolves asynchronously.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(toasts, ['无法打开系统浏览器']);
  page.detail = true;
  assert.equal(page.currentBackTitleBarMenuContent().value.length, 0);
  assert.equal(page.currentNavigationMenuContent().value.length, 0);
  page.detail = false;
  page.myPage = 'settings';
  assert.equal(page.currentBackTitleBarMenuContent().value.length, 0);
  assert.equal(page.currentNavigationMenuContent().value.length, 0);
});

test('manual repair discloses billing risk and is available only after an unconfirmed group is absent', () => {
  const item = job('book','failed');
  item.pending = [{requestId:'x',session:'',indices:[0,1]}];
  const {view, dialogs} = fixture(item);
  assert.equal(view.hasAbsent(item),false);
  item.pending[0].unlisted = true;
  assert.equal(view.hasAbsent(item),true);
  view.retryAbsent(item);
  assertSubmission(dialogs[0], /核对后补传缺失的 2 页.*重复计费/);
  dialogs[0].buttons[0].action();
  item.pending[0].session = 'ack';
  assert.equal(view.hasAbsent(item),false);
});

test('a missing whole-book request discloses the empty-batch check before a single file submission', () => {
  const item = { ...job('whole','failed'), batchId:'old', replace:true, submitted:8,
    pending:[{requestId:'missing', session:'', unlisted:true, indices:[0,1,2,3,4,5,6,7]}] };
  const {view, dialogs, calls} = fixture(item);
  view.retryAbsent(item);
  const prompt = dialogs[0];
  assertSubmission(prompt, /确认原批次为空后换批提交 8 页.*可能计费/);
  item.replace = false;
  prompt.buttons[1].action();
  assert.deepEqual(calls, []);
  item.replace = true;
  view.retryAbsent(item);
  dialogs[1].buttons[1].action();
  assert.deepEqual(calls, [['retryAbsent','whole','missing']]);
});

test('staged files, unknown creation receipts and file imports offer distinct recovery options', () => {
  const item = { ...job('staged','failed'), error:'网络中断', submitted:0,
    fileBatch:{requestId:'request', fileId:'file-a', name:'name-a'} };
  const {view,render,actions,calls,dialogs} = fixture(item);
  render(item);
  actions.get('重试')();
  assertSubmission(dialogs[0], /已上传.*创建批次.*可能计费/);
  item.fileBatch.creating = true;
  dialogs[0].buttons[1].action();
  assert.deepEqual(calls, []);
  render(item);
  actions.get('重试')();
  assert.match(dialogs[1].message, /只核对.*是否已创建.*不会重新上传或创建新批次/);
  assert.ok(!dialogs[1].onAccept);
  item.fileBatch.fileId = 'file-b';
  dialogs[1].buttons[1].action();
  assert.deepEqual(calls, []);
  item.pending = [{requestId:'request', unlisted:true, session:'', indices:[0,1]}];
  assert.equal(view.hasAbsent(item), false);
  view.retryAbsent(item);
  assert.equal(dialogs.length, 2);
  Object.assign(item, { batchId:'new', submitted:8, state:'active', error:'', phase:'Grok 正在导入文件，可关闭应用' });
  item.pending[0].session = 'new';
  assert.equal(view.status(item), item.phase);
  assert.deepEqual(render(item), ['刷新','终止']);
  item.state = 'failed';
  item.error = '网络中断';
  assert.equal(view.hasAbsent(item), false);
  assert.deepEqual(render(item), ['重新读取','终止','移除']);
  actions.get('重新读取')();
  assert.deepEqual(calls, [['resume','staged']]);
});

test('cloud status keeps request totals distinct from returned pages and shows check times and bounded retries', () => {
  const row = { ...job('cloud'), batchId: 'batch', submitted: 10, completed:0, reused:0, route:'inline',
    pending: [{ session:'batch', indices:[0,1,2,3,4,5,6,7,8,9] }] };
  const { view } = fixture(row);
  assert.equal(view.cloudProgress(row), '');
  assert.equal(view.stageNote(row), fineNotices.FINE_QUEUE_NOTICE);
  assert.match(view.stageNote(row), /高峰期等待时间可能超过 100 分钟.*云端排队.*停在 0%/);
  row.cloud = { checkedAt: new Date(2026,11,31,0,1,2).getTime(), total:1, pending:1, success:0, errors:0, cancelled:0 };
  assert.equal(view.stageNote(row), fineNotices.FINE_QUEUE_NOTICE);
  assert.match(view.stageNote({...row, submitted:5, waitingWave:true}), /云端排队.*\n暂停仅停止后续提交/);
  for (const change of [{state:'failed'}, {state:'paused'}, {error:'网络错误'}, {cloud:{pending:0}}, {submitted:5}]) {
    assert.doesNotMatch(view.stageNote({...row,...change}), /云端排队/);
  }
  const key = view.cloudProgress(view.live(row));
  assert.match(view.cloudProgress(row), /待处理 1 条请求.*整本译文\n上次查询 2026\/12\/31 00:01:02/);
  assert.match(view.progress(row), /已翻译 0 \/ 10 页/);
  row.cloud.checkedAt += 12000;
  assert.notEqual(view.cloudProgress(view.live(row)), key);
  row.lookupRetries = 1;
  assert.doesNotMatch(view.stageNote(row), /云端排队/);
  assert.match(view.cloudProgress(row), /00:01:14\n.*重查原批次.*1\/3/);
  Object.assign(row.cloud, {total:4, pending:1, success:1, errors:1, cancelled:1});
  assert.match(view.cloudProgress(row), /请求 4 条.*待处理 1.*成功 1.*失败 1.*已取消 1/);
  row.state = 'done';
  assert.equal(view.cloudProgress(row), '');
  assert.match(source,/Text\(this.cloudProgress\(this.live\(job\)\)\)/);
});
