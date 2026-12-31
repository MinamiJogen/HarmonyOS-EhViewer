import { common } from '@kit.AbilityKit';
import { LengthMetrics, UIContext } from '@kit.ArkUI';
import { QueuePager } from '../../components/QueuePager';
import { WATERFALL_COLUMN_GAP, WATERFALL_ROW_GAP, WaterfallPinchHandler,
  waterfallCoverHeight, waterfallTemplate } from '../../components/WaterfallLayout';
import { SHOWCASE_MODE_KEY } from '../../constants/AppConstants';
import { downloadCardPadding, DOWNLOAD_BOTTOM_GAP, DOWNLOAD_SECTION_GAP,
  DOWNLOAD_MENU_DIAMETER, DOWNLOAD_MENU_OFFSET, DOWNLOAD_MENU_TARGET } from '../../download/DownloadLayout';
import { DownloadedGalleryCover } from '../../download/DownloadedGalleryCover';
import { LocalGalleryRecord } from '../../models/LocalModels';
import { isNonHCategory } from '../../privacy/ShowcaseMode';
import { IMMERSIVE_DIALOG_MATERIAL, IMMERSIVE_MENU_MATERIAL, IMMERSIVE_SHEET_MATERIAL } from '../../styles/ImmersiveMaterials';
import { feedbackTransition, listItemTransition } from '../../styles/Transitions';
import { fineJobs } from './FineJobs';
import { FINE_QUEUE_NOTICE, FINE_SERVICE_NAME } from './FineNotice';
import { FineConfirmPanel, FineDialog } from './FineConfirmDialog';
import { FineBatch, FineJob, fineLettering } from './FinePlan';
import { FineReplyView } from './FineReplyView';

const BILLING_URL = 'https://console.x.ai/team/default/billing';

export async function openFineBilling(uiContext: UIContext): Promise<void> {
  const context = uiContext.getHostContext() as common.UIAbilityContext | undefined;
  if (!context) return;
  try {
    await context.startAbility({
      action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: BILLING_URL
    });
  } catch (_) {
    uiContext.getPromptAction().showToast({ message: '无法打开系统浏览器', duration: 2200 });
  }
}

@Component
export struct FineQueueView {
  @Prop contentWidth: number = 320;
  @Prop contentTopInset: number = 0;
  @Prop contentBottomInset: number = 0;
  @Prop active: boolean = false;
  @Prop largeCards: boolean = false;
  shelfScroller: Scroller = new Scroller();
  activeScroller: Scroller = new Scroller();
  private readonly flowScroller: Scroller = new Scroller();
  onPinch: WaterfallPinchHandler = (_event: GestureEvent, _flow: Scroller): void => {};
  onSwitch: (active: boolean) => void = (): void => {};
  directoryForCover: (record: LocalGalleryRecord) => string = (_record: LocalGalleryRecord): string => '';
  onOpen: (record: LocalGalleryRecord) => void = (_record: LocalGalleryRecord): void => {};
  imageUrlForCover: (value: string) => string = (value: string): string => value;
  @StorageLink('fine_progress') private revision: number = 0;
  @StorageLink('app_lock_foreground_required') @Watch('closeRepliesForLock') private lockRequired: boolean = false;
  @StorageProp('showcase_reclassified') @Watch('showcaseChanged') private showcaseReclassified: number[] = [];
  @StorageProp(SHOWCASE_MODE_KEY) @Watch('showcaseChanged') private showcaseMode: boolean = false;
  @State private replyVisible: boolean = false;
  @State private replyJobId: string = '';

  private service(job: FineJob): string {
    return 'Grok Batch API' + (job.model ? ' · ' + job.model : '') + (job.route === 'files' ? ' · Grok Files' : '');
  }

  private visibleJobs(): FineJob[] {
    const jobs = fineJobs.list();
    if (!this.showcaseMode) return jobs;
    return jobs.filter((job: FineJob) => isNonHCategory(job.record.categoryLabel) &&
      !this.showcaseReclassified.includes(job.record.gid));
  }

  // Keep the job's full page data out of ArkUI state.
  private rows(_revision: number, active: boolean = this.active): FineJob[] {
    const jobs = this.visibleJobs();
    if (!active) return jobs.filter((job: FineJob) => job.state === 'done');
    const remaining = jobs.filter((job: FineJob) => job.state !== 'done');
    return remaining.filter((job: FineJob) => job.state !== 'cancelled')
      .concat(remaining.filter((job: FineJob) => job.state === 'cancelled'));
  }

  // Jobs mutate in place. Observe the worker revision on the individual
  // controls so a poll never remounts a cover or replays the row animation.
  private live(job: FineJob): FineJob {
    void this.revision;
    return job;
  }

  private activeJobs(): FineJob[] {
    return this.rows(this.revision, true).filter((job: FineJob) => job.state !== 'cancelled');
  }

  private totalLabel(): string {
    const jobs = this.activeJobs();
    const pages = jobs.reduce((sum: number, job: FineJob) => sum + job.record.pages, 0);
    const translated = jobs.reduce((sum: number, job: FineJob) => sum + job.completed, 0);
    const lettered = jobs.reduce((sum: number, job: FineJob) => sum + (job.lettered ?? 0), 0);
    return jobs.length + ' 个任务 · 共 ' + pages + ' 页\n已翻译 ' + translated + ' 页 · 已嵌字 ' + lettered + ' 页';
  }

  private percent(job?: FineJob): number {
    if (job?.state === 'done') return 100;
    if (job && this.uploadPercent(job) >= 0) return this.uploadPercent(job);
    const jobs = job ? [job] : this.activeJobs();
    const pages = jobs.reduce((sum: number, row: FineJob) => sum + row.record.pages, 0);
    const done = jobs.reduce((sum: number, row: FineJob) => sum + row.completed + (row.lettered ?? 0), 0);
    return pages ? Math.min(99, Math.floor(50 * done / pages)) : 0;
  }

  private title(job: FineJob): string {
    return job.record.title || job.record.titleJpn || '画廊 ' + job.record.gid;
  }

  private date(timestamp: number): string {
    const d = new Date(timestamp);
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
      d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
  }

  private expiry(job: FineJob): string {
    if (!job.batchId || fineLettering(job) || job.state === 'done' || job.state === 'cancelled') return '';
    const timestamp = job.expiresAt ?? 0;
    if (timestamp <= 0 || !Number.isFinite(new Date(timestamp).getTime())) return '';
    if (timestamp <= Date.now()) return '批次已于 ' + this.date(timestamp) + ' 到期，可能无法再收取结果。';
    return '批次到期时间 ' + this.date(timestamp) + '，请在到期前打开应用收取结果。';
  }

  private refused(job: FineJob): boolean {
    return job.error.startsWith('模型拒绝了本次翻译请求') || job.error.startsWith('云端安全检查未通过');
  }

  private status(job: FineJob): string {
    switch (job.state) {
      case 'paused':
        if (fineLettering(job)) return job.error ? '本地嵌字失败' : '已暂停嵌字';
        return '已暂停提交';
      case 'failed':
        if (fineLettering(job)) return '本地嵌字失败';
        if (job.error.includes('API Key') && this.allSubmitted(job) && job.pending.length) return '查收暂停 · 请检查密钥';
        if (job.route === 'files' && !job.allowFiles) return '待确认使用公开链接';
        return this.refused(job) ? '云端已拒绝翻译' : '翻译失败';
      case 'stopping': return job.error ? '未能确认终止' : '正在终止';
      case 'cancelled': return '已终止';
      case 'done': return '已完成';
      default:
        if (fineLettering(job)) return '正在本地嵌字';
        if (job.fileBatch && job.batchId && job.phase) return job.phase;
        if (job.waitingWave) return '已提交当前批次，可暂时退出';
        return this.allSubmitted(job) && job.completed < job.record.pages ? '已全部提交，可关闭应用' :
          (job.phase || '翻译中');
    }
  }

  private cloudProgress(job: FineJob): string {
    if (!job.batchId || fineLettering(job) || job.state === 'done' || job.state === 'cancelled' || job.state === 'stopping') return '';
    const cloud = job.cloud;
    const retries = job.lookupRetries ?? 0;
    const retry = retries > 0 && job.state === 'active' ? '正在重查原批次（' + retries + '/3），不会重新提交' : '';
    if (!cloud) return retry;
    const d = new Date(cloud.checkedAt);
    const stamp = this.date(cloud.checkedAt) + ':' + d.getSeconds().toString().padStart(2, '0');
    let note = '云端请求 ' + cloud.total + ' 条 · 待处理 ' + cloud.pending;
    if (cloud.success !== undefined) note += ' · 成功 ' + cloud.success;
    if (cloud.errors !== undefined) note += ' · 失败 ' + cloud.errors;
    if (cloud.cancelled) note += ' · 已取消 ' + cloud.cancelled;
    if (cloud.total === 1 && cloud.pending === 1 && this.allSubmitted(job) && job.completed === job.reused) {
      note = job.reused ? '云端待处理 1 条请求，完成后一次返回更新页' : '云端待处理 1 条请求，完成后一次返回整本译文';
    }
    if (job.fileBatch && cloud.total === 0) note = '文件已上传，等待 Grok 导入请求';
    return note + '\n上次查询 ' + stamp + (retry ? '\n' + retry : '');
  }

  // A persisted submission intent is not proof that the cloud accepted those pages.
  private unconfirmed(job: FineJob): number {
    return job.pending.reduce((total: number, batch: FineBatch) => total + (batch.session ? 0 : batch.indices.length), 0);
  }

  private allSubmitted(job: FineJob): boolean {
    return job.submitted + job.reused >= job.record.pages && this.unconfirmed(job) === 0;
  }

  private fileNotice(job: FineJob): string {
    if (job.route !== 'files' || !job.allowFiles) return '';
    if (fineLettering(job) || job.state === 'done' || job.state === 'cancelled') {
      return job.sheets.some(sheet => !!sheet.asset) ? '部分图片尚未确认删除，公开链接到期后失效。' : '';
    }
    const next = job.waitingWave && job.state === 'active' ?
      '请在批次到期前打开应用，收取结果后继续上传其余页面。' : '';
    return next + '临时公开链接最长有效 48 小时，暂停或退出不会撤销链接。';
  }

  private uploadPercent(job: FineJob): number {
    if (job.state !== 'active' || fineLettering(job) || job.waitingWave || this.allSubmitted(job)) return -1;
    return Math.max(0, Math.min(99, job.percent || 0));
  }

  private progress(job: FineJob): string {
    if (fineLettering(job)) {
      return '已翻译 ' + job.completed + ' 页 · 已嵌字 ' + (job.lettered ?? 0) + ' / ' + job.record.pages + ' 页';
    }
    const unknown = this.unconfirmed(job);
    if (this.refused(job) && !job.pending.length) {
      return '已翻译 ' + job.completed + ' / ' + job.record.pages + ' 页 · 本次未收到译文';
    }
    const percent = this.uploadPercent(job);
    return (percent >= 0 ? '提交进度 ' + percent + '% · ' : '') +
      '已翻译 ' + job.completed + ' / ' + job.record.pages + ' 页 · 已提交 ' + (job.submitted - unknown) + ' 页' +
      (unknown > 0 ? ' · 待确认 ' + unknown + ' 页' : '') +
      (job.reused > 0 ? ' · 复用 ' + job.reused + ' 页' : '');
  }

  private stageNote(job: FineJob): string {
    if (fineLettering(job)) {
      if (job.state === 'paused' && !job.error) return '已保存嵌字进度，点「继续」从断点恢复。';
      if (job.state === 'failed' || job.state === 'paused') return '重试只处理本地嵌字，不会再次计费。';
      if (job.state === 'active') return '嵌字进度逐页保存。关闭应用后，下次打开会自动继续。';
      return '';
    }
    const allSubmitted = this.allSubmitted(job);
    const waiting = job.state === 'active' && !job.error && !job.lookupRetries &&
      (allSubmitted || job.waitingWave) && job.pending.length > 0 && (!job.cloud || job.cloud.pending > 0);
    if (job.state === 'paused' || (job.state === 'active' && !allSubmitted)) {
      return (waiting ? FINE_QUEUE_NOTICE + '\n' : '') + '暂停仅停止后续提交。已发出的翻译请求仍可能计费。';
    }
    return waiting ? FINE_QUEUE_NOTICE : '';
  }

  private usage(job: FineJob): string {
    if (job.submitted === 0 && job.reused === job.record.pages) return '全部复用已有译文，未提交新请求。';
    // Outstanding receipts carry snapshots. fineReceive removes a receipt
    // when it moves its final cost to the job, so a reread never double counts.
    let count = job.tokens;
    let amount = job.usd;
    let missing = job.missingCost;
    for (const batch of job.pending) {
      count += batch.tokens ?? 0;
      if (batch.usd === undefined || batch.usd < 0) missing = true;
      else amount = Math.max(0, amount) + batch.usd;
    }
    const tokens = count > 0 ? count + ' tokens' : '用量未返回';
    if (amount < 0) return tokens + ' · 金额未返回';
    const cost = (missing ? '部分费用 ' : '费用 ') + '$' + amount.toFixed(6);
    return tokens + ' · ' + cost + (amount === 0 ? '（仍可能计费）' : '');
  }

  private confirm(job: FineJob, label: string, message: string, action: (id: string) => void, submitting: boolean = false): void {
    if (!this.visibleJobs().some((row: FineJob) => row.id === job.id)) return;
    const state = job.state;
    const local = fineLettering(job);
    const batchId = job.batchId;
    const route = job.route;
    const allowed = job.allowFiles;
    const waiting = job.waitingWave;
    const submitted = job.submitted;
    const file = job.fileBatch?.fileId;
    const creating = job.fileBatch?.creating;
    const id = job.id;
    const accept = (): void => {
      if (this.visibleJobs().some((row: FineJob) =>
        row.id === id && row.state === state && row.batchId === batchId && fineLettering(row) === local &&
        row.route === route && row.allowFiles === allowed &&
        (state === 'active' || (row.waitingWave === waiting && row.submitted === submitted &&
        row.fileBatch?.fileId === file && row.fileBatch?.creating === creating)))) action(id);
    };
    if (submitting) {
      const dialog = new FineDialog({ accept: label, onAccept: accept, files: route === 'files', hint: message });
      dialog.open(this.getUIContext(), () => { this.FinePrompt(dialog); });
      return;
    }
    this.getUIContext().showAlertDialog({
      title: FINE_SERVICE_NAME,
      subtitle: label + '精翻任务？',
      systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
      message: this.title(job).slice(0, 48) + '\n\n' + message,
      buttons: [
        { value: '取消', fontColor: '#A85474', action: (): void => {} },
        { value: label, fontColor: '#A85474', action: accept }
      ]
    });
  }

  private retry(job: FineJob, label: string = '重试'): void {
    if (fineLettering(job)) {
      fineJobs.resume(job.id);
      return;
    }
    let notice = '将核对已提交的请求，不会重新上传。';
    let submitting = false;
    if (job.onlyReuse) {
      notice = '仅复用已有译文，不会上传图片或产生费用。';
    } else if (job.fileBatch?.creating && !job.batchId) {
      notice = '只核对 Grok 文件批次是否已创建，不会重新上传或创建新批次。';
    } else if (job.fileBatch && !job.batchId) {
      submitting = true;
      notice = '用已上传的文件创建批次，可能计费。';
    } else if (job.submitted + job.reused < job.record.pages) {
      submitting = true;
      notice = job.waitingWave ? '查收后继续上传剩余页面，可能计费。' :
        this.refused(job) && !job.pending.length ?
        '重新提交仍可能被拒绝并产生费用。' : '核对后继续提交，可能计费。';
    }
    const files = submitting && job.route === 'files';
    this.confirm(job, label, notice, (id: string) => fineJobs.resume(id, files), submitting);
  }

  private recoverRead(job: FineJob): void {
    this.confirm(job, '用当前密钥查收', '请先在「翻译服务」中保存原密钥或同一 Grok 团队的密钥。' +
      '应用会核对原批次和请求编号，能访问时仅查询进度、收取结果。不会重新上传、创建或取消任务。' +
      '新密钥的查收权限只对这个批次生效。', (id: string) => fineJobs.recoverRead(id));
  }

  private retryAbsent(job: FineJob): void {
    if (!this.hasAbsent(job)) return;
    const group = job.pending.find((item: FineBatch) => !item.session && item.unlisted);
    if (!group) return;
    const requestId = group.requestId;
    const replace = fineJobs.canReplaceEmpty(job);
    const files = job.route === 'files';
    const notice = replace ?
      '确认原批次为空后换批提交 ' + group.indices.length + ' 页，可能计费。' :
      '核对后补传缺失的 ' + group.indices.length + ' 页，可能重复计费。';
    this.confirm(job, '核对并补传', notice,
      (id: string) => {
        if (fineJobs.canReplaceEmpty(job) === replace) fineJobs.retryAbsent(id, requestId, files);
      }, true);
  }

  private hasAbsent(job: FineJob): boolean {
    return job.state === 'failed' && !job.fileBatch &&
      job.pending.some((group: FineBatch) => !group.session && group.unlisted);
  }

  private resubmit(job: FineJob): void {
    const files = job.route === 'files';
    this.confirm(job, '重新提交', '重新提交剩余 ' + (job.record.pages - job.completed) + ' 页会再次计费。',
      (id: string) => fineJobs.resubmit(id, files), true);
  }

  private stop(job: FineJob): void {
    const notice = fineLettering(job) ? '将停止本地嵌字并删除本次已保存的嵌字图层。此操作无法恢复，原图不受影响。' :
      '将停止后续提交，并尝试取消批次中待处理的翻译请求。已处理的请求仍会计费。' +
      (job.route === 'files' && job.allowFiles ? '应用会尝试删除 Grok Files 中的图片。若清理失败，公开链接到期后失效。' : '');
    this.confirm(job, '终止', notice,
      (id: string) => fineJobs.stop(id));
  }

  private remove(job: FineJob): void {
    const local = fineLettering(job) || job.state === 'done' || job.state === 'cancelled';
    this.confirm(job, '移除', '将删除本机任务记录、原始回复、译文和嵌字图层，保留原图。' +
      (local ? '' : '移除不会终止云端任务，仍可能计费。') +
      (job.route === 'files' && job.allowFiles ? '移除记录不会撤销仍有效的公开链接，链接到期后失效。' : ''),
      (id: string) => fineJobs.remove(id));
  }

  private closeRepliesForLock(): void {
    if (this.lockRequired) this.replyVisible = false;
  }

  private showcaseChanged(): void {
    if (this.replyJobId && !this.visibleJobs().some((row: FineJob) => row.id === this.replyJobId)) {
      this.replyJobId = '';
      this.replyVisible = false;
    }
  }

  private showReplies(job: FineJob): void {
    if (this.lockRequired || !this.visibleJobs().some((row: FineJob) => row.id === job.id)) return;
    this.replyJobId = job.id;
    this.replyVisible = true;
  }

  @Builder
  private FinePrompt(dialog: FineDialog): void {
    FineConfirmPanel(dialog);
  }

  @Builder
  private ReplySheet() {
    FineReplyView({
      jobId: this.replyJobId,
      onClose: (): void => { this.replyVisible = false; }
    });
  }

  @Builder
  private CompletedMenu(job: FineJob) {
    Menu() {
      MenuItem({ content: '查看画廊' }).onClick(() => this.onOpen(job.record));
      MenuItem({ content: '查看原始回复' }).onClick(() => this.showReplies(job));
      MenuItem({ content: '移除…' }).onClick(() => this.remove(job));
    }
  }

  @Builder
  private CompletedCard(job: FineJob) {
    Column({ space: 10 }) {
      DownloadedGalleryCover({
        directory: this.directoryForCover(job.record),
        fallbackUrl: job.record.cover,
        imageUrlForCover: this.imageUrlForCover,
        coverHeight: waterfallCoverHeight(job.record.pages, this.contentWidth, this.largeCards)
      });
      Text(this.title(job))
        .fontSize(15).lineHeight(21).fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
      Text(this.date(job.created)).fontSize(12).fontColor($r('sys.color.font_secondary'));
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center,
        space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
        Text(job.model || 'Grok')
          .fontSize(10).fontColor($r('sys.color.font_primary'))
          .padding({ left: 7, right: 7, top: 3, bottom: 3 })
          .backgroundColor('rgba(200,107,140,0.14)').borderRadius(9);
        Text(job.record.pages + 'P').fontSize(12).fontColor($r('sys.color.font_secondary'));
        if (job.reused > 0) {
          Text('复用 ' + job.reused + ' 页').fontSize(12).fontColor($r('sys.color.font_secondary'));
        }
      }.width('100%');
      if (this.fileNotice(this.live(job))) {
        Text(this.fileNotice(this.live(job))).fontSize(12).lineHeight(18)
          .fontColor($r('sys.color.font_secondary')).transition(feedbackTransition());
      }
      Row({ space: 5 }) {
        Text(this.usage(job).replace(' · ', '\n'))
          .layoutWeight(1).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_primary'));
        Button({ type: ButtonType.Circle }) {
          Row({ space: 3 }) {
            Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
            Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
            Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
          }
        }
        .width(DOWNLOAD_MENU_DIAMETER).height(DOWNLOAD_MENU_DIAMETER).padding(0)
        .responseRegion({ x: DOWNLOAD_MENU_OFFSET, y: DOWNLOAD_MENU_OFFSET,
          width: DOWNLOAD_MENU_TARGET, height: DOWNLOAD_MENU_TARGET })
        .backgroundColor($r('sys.color.comp_background_tertiary')).shadow({ radius: 0 })
        .accessibilityText('精翻操作，查看原始回复或移除')
        .bindMenu(this.CompletedMenu(job), { systemMaterial: IMMERSIVE_MENU_MATERIAL });
      }.width('100%');
    }
    .width('100%').padding(this.contentWidth < 320 ? 10 : 12)
    .backgroundColor($r('sys.color.comp_background_primary')).borderRadius(16).shadow({ radius: 0 })
    .alignItems(HorizontalAlign.Start)
    .bindContextMenu(this.CompletedMenu(job), ResponseType.LongPress, { systemMaterial: IMMERSIVE_MENU_MATERIAL })
    .onClick(() => this.onOpen(job.record));
  }

  @Builder
  private CompletedWaterfall() {
    WaterFlow({ scroller: this.flowScroller }) {
      ForEach(this.rows(this.revision, false), (job: FineJob) => {
        FlowItem() {
          this.CompletedCard(job);
        }.width('100%').transition(listItemTransition());
      }, (job: FineJob) => job.id);
    }
    .width('100%').height(LayoutPolicy.fixAtIdealSize)
    .columnsTemplate(this.contentWidth < 284 ? '1fr' : waterfallTemplate(this.contentWidth, this.largeCards))
    .columnsGap(WATERFALL_COLUMN_GAP).rowsGap(WATERFALL_ROW_GAP)
    .enableScrollInteraction(false).scrollBar(BarState.Off)
    .gesture(PinchGesture({ fingers: 2 })
      .onActionEnd((event: GestureEvent) => this.onPinch(event, this.flowScroller)));
  }

  @Builder
  private TotalProgressBlock() {
    Column({ space: 16 }) {
      Row({ space: 12 }) {
        Column({ space: 6 }) {
          Text('精翻总进度').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('sys.color.font_primary'));
          Text(this.totalLabel()).fontSize(13).fontColor($r('sys.color.font_secondary'));
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        Text(this.percent() + '%').fontSize(28).fontWeight(FontWeight.Bold).fontColor($r('sys.color.font_primary'));
      }.width('100%').alignItems(VerticalAlign.Center);
      Progress({ value: this.percent(), total: 100, type: ProgressType.Linear })
        .width('100%').color('#C86B8C').backgroundColor('rgba(128,128,136,0.16)')
        .style({ strokeWidth: 8 }).accessibilityText('精翻总进度 ' + this.percent() + '%');
      Text('翻译和嵌字各占一半进度。全部页面嵌字完成后，画廊会移至「已精翻」。')
        .fontSize(13).lineHeight(20).fontColor($r('sys.color.font_secondary'));
    }
    .width('100%').padding(downloadCardPadding(this.contentWidth)).alignItems(HorizontalAlign.Start)
    .borderRadius(20).backgroundColor($r('sys.color.comp_background_primary')).shadow({ radius: 0 });
  }

  @Builder
  private Header(job: FineJob) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 16 }) {
        Column() {
          DownloadedGalleryCover({
            directory: this.directoryForCover(job.record),
            fallbackUrl: job.record.cover,
            imageUrlForCover: this.imageUrlForCover,
            coverHeight: 88
          });
        }.width(64).height(88).borderRadius(10).clip(true);
        Column({ space: 8 }) {
          Text(this.title(job)).fontSize(16).lineHeight(23).fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary')).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.service(this.live(job))).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
          Text(this.status(this.live(job))).fontSize(13).lineHeight(19).fontWeight(FontWeight.Medium)
            .fontColor(this.live(job).error ? $r('sys.color.ohos_id_color_warning') : $r('sys.color.font_primary'));
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([$r('sys.color.font_secondary')]);
      }.width('100%').alignItems(VerticalAlign.Top);
    }
    .width('100%').constraintSize({ minHeight: 88 }).padding(0).backgroundColor(Color.Transparent)
    .borderRadius(10).accessibilityText('查看画廊 ' + this.title(job) + '，' + this.service(this.live(job)) + '，' + this.status(this.live(job)))
    .onClick(() => this.onOpen(job.record));
  }

  @Builder
  private Action(label: string, destructive: boolean, action: () => void) {
    if (destructive) {
      Button(label, { type: ButtonType.Normal })
        .constraintSize({ minWidth: this.contentWidth < 340 ? 56 : 80, minHeight: 48 })
        .padding({ left: 10, right: 10 }).fontSize(15).fontColor($r('sys.color.ohos_id_color_warning'))
        .backgroundColor($r('sys.color.comp_background_tertiary')).borderRadius(12).shadow({ radius: 0 })
        .transition(feedbackTransition()).onClick(action);
    } else {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.contentWidth >= 340) {
            SymbolGlyph(label === '暂停' ? $r('sys.symbol.pause_fill') :
              label === '继续' ? $r('sys.symbol.play_fill') : $r('sys.symbol.arrow_clockwise'))
              .fontSize(18).fontColor([label === '暂停' ? $r('sys.color.font_primary') : Color.White]);
          }
          Text(label).fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(label === '暂停' ? $r('sys.color.font_primary') : Color.White);
        }.width('100%').justifyContent(FlexAlign.Center).transition(listItemTransition());
      }
      .layoutWeight(1).constraintSize({ minHeight: 48 }).padding(6)
      .backgroundColor(label === '暂停' ? $r('sys.color.comp_background_tertiary') : '#A85474')
      .shadow({ radius: 0 }).animation({ duration: 160, curve: Curve.EaseOut })
      .borderRadius(12).accessibilityText(label).onClick(action);
    }
  }

  @Builder
  private Actions(job: FineJob) {
    Row({ space: 12 }) {
      if (this.live(job).state === 'active') {
        if (!fineLettering(this.live(job)) && (this.allSubmitted(job) || job.waitingWave)) {
          this.Action('刷新', false, () => fineJobs.refresh());
        }
        if (fineLettering(this.live(job)) || !this.allSubmitted(job)) {
          this.Action('暂停', false, () => fineJobs.pause(job.id));
        }
      } else if (this.live(job).state === 'paused' && !job.error) {
        this.Action('继续', false, () => this.retry(job, '继续'));
      } else if (this.live(job).state === 'failed' || job.state === 'paused') {
        if (this.allSubmitted(this.live(job)) && job.pending.length > 0) {
          this.Action('重新读取', false, () => fineJobs.resume(job.id));
        } else {
          this.Action('重试', false, () => this.retry(job));
        }
      }
      if (this.live(job).state === 'active' || job.state === 'paused' || job.state === 'failed' ||
        (job.state === 'stopping' && job.error.length > 0)) {
        this.Action('终止', true, () => this.stop(job));
      }
      if (this.live(job).state === 'done' || job.state === 'cancelled' || job.error.length > 0) {
        this.Action('移除', true, () => this.remove(job));
      }
    }.width('100%');
  }

  @Builder
  private Card(job: FineJob) {
    Column({ space: 18 }) {
      this.Header(job);
      Column({ space: 12 }) {
        Row({ space: 12 }) {
          Text(this.progress(this.live(job))).layoutWeight(1)
            .fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
          if (this.live(job).state !== 'cancelled' && this.uploadPercent(job) < 0) {
            Text(this.percent(this.live(job)) + '%')
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_primary'));
          }
        }.width('100%');
        if (this.live(job).state !== 'cancelled') {
          Progress({ value: this.percent(this.live(job)), total: 100, type: ProgressType.Linear })
            .width('100%').color('#C86B8C').backgroundColor('rgba(128,128,136,0.16)')
            .style({ strokeWidth: 6 }).accessibilityText(this.progress(this.live(job)));
        }
        if (this.cloudProgress(this.live(job))) {
          Text(this.cloudProgress(this.live(job))).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        } else {
          Text('提交时间 ' + this.date(job.created)).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        }
        if (this.expiry(this.live(job))) {
          Text(this.expiry(this.live(job))).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        }
        if (this.live(job).tokens > 0 || job.usd >= 0 || job.reused === job.record.pages || (job.error && job.pending.length > 0)) {
          Text(this.usage(this.live(job))).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        }
        if (this.fileNotice(this.live(job))) {
          Text(this.fileNotice(this.live(job))).fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        }
        if (this.stageNote(this.live(job))) {
          Text(this.stageNote(this.live(job)))
            .fontSize(13).lineHeight(19).fontColor($r('sys.color.font_secondary'));
        }
        if (this.live(job).error) {
          Text(this.live(job).error).fontSize(13).lineHeight(19).fontColor($r('sys.color.ohos_id_color_warning'))
            .copyOption(CopyOptions.LocalDevice).transition(feedbackTransition());
        }
      }.width('100%').alignItems(HorizontalAlign.Start);
      if (this.live(job).state !== 'stopping' || job.error.length > 0) {
        this.Actions(job);
      }
      if (this.live(job).replies?.length || job.state === 'failed' || job.state === 'cancelled') {
        Button('查看原始回复').width('100%').constraintSize({ minHeight: 48 }).fontSize(15)
          .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .borderRadius(12).shadow({ radius: 0 }).transition(feedbackTransition()).onClick(() => this.showReplies(job));
      }
      if (this.hasAbsent(this.live(job))) {
        Button('核对并补传缺失组').width('100%').constraintSize({ minHeight: 48 }).fontSize(15)
          .fontColor($r('sys.color.ohos_id_color_warning')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .borderRadius(12).shadow({ radius: 0 }).transition(feedbackTransition()).onClick(() => this.retryAbsent(job));
      }
      if (fineJobs.canRecoverRead(this.live(job))) {
        Button('用当前密钥查收').width('100%').constraintSize({ minHeight: 48 }).fontSize(15)
          .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .borderRadius(12).shadow({ radius: 0 }).transition(feedbackTransition()).onClick(() => this.recoverRead(job));
      }
      if (fineJobs.canResubmit(this.live(job))) {
        Button('重新提交未完成页（再次计费）').width('100%').constraintSize({ minHeight: 48 }).fontSize(15)
          .fontColor($r('sys.color.ohos_id_color_warning')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .borderRadius(12).shadow({ radius: 0 }).transition(feedbackTransition()).onClick(() => this.resubmit(job));
      }
    }
    .width('100%').padding(downloadCardPadding(this.contentWidth)).alignItems(HorizontalAlign.Start)
    .backgroundColor($r('sys.color.comp_background_primary')).borderRadius(20).shadow({ radius: 0 });
  }

  @Builder
  private EmptyState(active: boolean) {
    Column({ space: 12 }) {
      SymbolGlyph($r('sys.symbol.translate')).fontSize(40).fontColor([$r('sys.color.font_secondary')]);
      Text(active ? '暂无进行中的精翻任务' : '暂无已精翻画廊')
        .fontSize(18).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_primary'));
      if (active && this.rows(this.revision, false).length > 0) {
        Button('查看已精翻画廊').constraintSize({ minHeight: 48 }).fontSize(15)
          .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
          .shadow({ radius: 0 }).onClick(() => this.onSwitch(false));
      }
    }
    .width('100%').constraintSize({ minHeight: 168 }).padding(20).justifyContent(FlexAlign.Center)
    .borderRadius(20).backgroundColor($r('sys.color.comp_background_primary')).shadow({ radius: 0 });
  }

  @Builder
  private CompletedPage() {
    Scroll(this.shelfScroller) {
      Column() {
        if (this.rows(this.revision, false).length > 0) {
          this.CompletedWaterfall();
        } else {
          this.EmptyState(false);
        }
      }.width('100%').alignItems(HorizontalAlign.Center);
    }
    .width(this.contentWidth).height('100%').align(Alignment.Top)
    .contentStartOffset(this.contentTopInset).contentEndOffset(this.contentBottomInset + DOWNLOAD_BOTTOM_GAP)
    .scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring).clip(true);
  }

  @Builder
  private ActivePage() {
    List({ space: DOWNLOAD_SECTION_GAP, scroller: this.activeScroller }) {
      if (this.activeJobs().length > 0) {
        ListItem() { this.TotalProgressBlock(); }.width('100%').height(undefined).borderRadius(20);
      }
      if (this.rows(this.revision, true).length === 0) {
        ListItem() { this.EmptyState(true); }.height(undefined).transition(feedbackTransition());
      }
      ForEach(this.rows(this.revision, true), (job: FineJob) => {
        ListItem() {
          this.Card(job);
        }.width('100%').height(undefined).borderRadius(20).transition(listItemTransition());
      }, (job: FineJob) => job.id);
    }
    .width(this.contentWidth).height('100%')
    .contentStartOffset(this.contentTopInset).contentEndOffset(this.contentBottomInset + DOWNLOAD_BOTTOM_GAP)
    .scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true }).clip(true);
  }

  build() {
    Column() {
      QueuePager({
        active: this.active,
        onSwitch: this.onSwitch,
        shelf: (): void => { this.CompletedPage(); },
        tasks: (): void => { this.ActivePage(); }
      });
    }
    .width('100%').height('100%')
    .bindSheet($$this.replyVisible, this.ReplySheet(), {
      mode: SheetMode.OVERLAY, height: SheetSize.LARGE,
      width: this.contentWidth > 560 ? 560 : '100%', systemMaterial: IMMERSIVE_SHEET_MATERIAL,
      dragBar: true,
      enableFloatingDragBar: true,
      showClose: false,
      preferType: SheetType.BOTTOM,
      onDisappear: (): void => { this.replyVisible = false; this.replyJobId = ''; }
    });
  }
}
