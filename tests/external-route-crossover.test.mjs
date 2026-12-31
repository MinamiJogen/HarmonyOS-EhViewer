import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const src = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const methods = ['applyPendingDownloadRouteEvent', 'resetForExternalRoute', 'prepareMySubPageLocal',
  'canAcceptDrop', 'receiveDrop', 'routeWorkspaceAction', 'readyToResume', 'createSummaryFromDetail'];
const body = methods.map(name => {
  const start = src.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
  assert.notEqual(start, -1, name);
  return src.slice(start, src.indexOf('\n  }', start) + 4);
}).join('\n');
const Page = vm.runInNewContext(stripTypeScriptTypes('class Page {' + body + '}\nPage'), {
  DOWNLOAD_ROUTE_ACTION_ACTIVE:'active', MY_PAGE_DOWNLOADS:'downloads', DOWNLOAD_VIEW_ACTIVE:'active',
  LIBRARY_DOWNLOADS:2, LIBRARY_FAVORITES:0, LIBRARY_HISTORY:1, NAV_LIBRARY:2, NAV_SEARCH:1,
  DragResult:{ DRAG_SUCCESSFUL:'ok', DRAG_FAILED:'failed' }, droppedFile:e=>e.file,
  workspaceBridge:{getWindow:()=>null}, ROUTE_NATIVE_DETAIL:'detail'
});
function create() {
  const calls = [];
  const noop = () => {};
  const page = Object.assign(new Page(), {
    isReady:true, workspaceReady:true, updatePopupPageVisible:true, downloadRouteTarget:'active',
    downloadRouteEventId:1, handledDownloadRouteEventId:0, workspaceRequest:0, detailRequest:0,
    nativeAllPreviewLoadSerial:1, nativeViewMode:'reader', previousReaderSite:'ex', siteMode:'e',
    offlineReaderActive:true, auto:true, fullScreenWebUrl:'',
    shouldShowAppLockOverlay(){return this.locked;}, shouldShowLoginGate:()=>false,
    hasActiveReaderPage(){ return this.nativeViewMode==='reader'; },
    persistCurrentReaderProgress(){calls.push('save '+this.siteMode);},
    stopReaderRuntimeState(){calls.push('stop'); this.auto=false;},
    invalidateSearchRequests:noop, clearReaderTransitionSnapshot:noop, clearPushedNativeRouteState:noop,
    clearTagSearchReturnDetail:noop, clearMyNavigationPath:noop, hideSearchSuggestionOverlay:noop,
    sectionForSubPage:()=>2, libraryPanelForPage:()=>2, syncDownloadStateFromDatabase:()=>calls.push('sync'),
    setDownloadViewMode:mode=>calls.push(mode), importLocalBookUri:()=>calls.push('book'),
    acceptImportedImage:()=>calls.push('image'), setActiveSection:noop, syncSiteModeFromUrl:noop,
    createSummaryFromGalleryUrl:detailUrl=>({gid:1,detailUrl,pages:0,title:'placeholder'}),
    ensureNativeSiteReady:()=>true, createRecordFromSummary:s=>s,
    recordHistory(s){if (!this.privateBrowsing) calls.push(s.title);},
    async loadNativeRoute(summary){
      this.nativeViewMode='detail';
      this.nativeDetail={...summary,pages:20,title:'loaded'};
    }
  });
  return {page,calls};
}
test('an active download notification is consumed once, after unlock, on the visible page', () => {
  const {page,calls}=create();
  for (const [key,blocked] of [['childRoute',true],['workspaceReady',false],['updatePopupPageVisible',false],['locked',true]]) {
    page[key]=blocked;
    assert.equal(page.applyPendingDownloadRouteEvent(),false);
    page[key]=!blocked;
  }
  assert.deepEqual(calls,[]);
  assert.equal(page.applyPendingDownloadRouteEvent(),true);
  assert.deepEqual(calls,['save e','stop','sync','active']);
  assert.deepEqual([page.nativeViewMode,page.siteMode,page.offlineReaderActive,page.auto],['list','ex',false,false]);
  assert.equal(page.downloadRouteTarget,'');
  page.handledDownloadRouteEventId=0;
  assert.equal(page.applyPendingDownloadRouteEvent(),false);
  assert.equal(calls.length,4);
});
test('a reader still fetching the first page restores the site on notification without saving a fake page', () => {
  const {page,calls}=create();
  page.hasActiveReaderPage=()=>false;
  page.downloadWorkerRunning=true;
  page.applyPendingDownloadRouteEvent();
  assert.equal(page.siteMode,'ex');
  assert.deepEqual(calls,['stop','active']);
});
test('a drop cannot report success during reading, file import or image processing', () => {
  const {page,calls}=create();
  const event={file:{kind:'archive',value:'test.cbz'},setResult:r=>calls.push(r)};
  page.receiveDrop(event);
  page.nativeViewMode='list';
  page.utilityBusy=true;
  page.receiveDrop(event);
  page.utilityBusy=false;
  page.imageSearchLoading=true;
  page.receiveDrop(event);
  page.imageSearchLoading=false;
  page.receiveDrop(event);
  event.file.kind='image';
  page.receiveDrop(event);
  assert.deepEqual(calls,['failed','failed','failed','book','ok','image','ok']);
});
test('shared galleries record resolved metadata only while current and public', async () => {
  for (const scenario of ['ok','superseded','error','private','latePrivate']) {
    const {page,calls}=create();
    page.privateBrowsing=scenario==='private';
    const opening=page.routeWorkspaceAction({kind:'gallery',value:'gallery-url'});
    if (scenario==='superseded') page.workspaceRequest++;
    if (scenario==='error') page.nativeError='error';
    page.privateBrowsing=scenario==='latePrivate';
    await opening;
    assert.deepEqual(calls,scenario==='ok'?['save e','stop','loaded']:['save e','stop'],scenario);
  }
});
