import { fineJobs } from './FineJobs';
import { FineJob, FineReply } from './FinePlan';

const REPLY_CHUNK = 6144;

// Compute each boundary identically from either side. A surrogate pair or
// CRLF straddling the nominal boundary moves into the following segment.
function replyBoundary(body: string, index: number): number {
  const offset = index * REPLY_CHUNK;
  if (offset <= 0 || offset >= body.length) return Math.min(body.length, Math.max(0, offset));
  const before = body.charCodeAt(offset - 1);
  const after = body.charCodeAt(offset);
  if ((before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) ||
    (before === 13 && after === 10)) return offset - 1;
  return offset;
}

function replyKind(kind: string): string {
  if (kind === 'overview') return '旧版作品资料';
  if (kind === 'overview_refusal') return '旧版拒绝说明';
  if (kind === 'refusal') return '拒绝说明';
  if (kind === 'artifact') return '结果文件';
  return '模型回复';
}

function replyTime(created: number): string {
  const d = new Date(created);
  if (!Number.isFinite(d.getTime())) return '时间未知';
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
    d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0') + ':' +
    d.getSeconds().toString().padStart(2, '0');
}

@Component
export struct FineReplyView {
  @Prop @Watch('jobChanged') jobId: string = '';
  onClose: () => void = (): void => {};
  @StorageLink('fine_progress') @Watch('historyChanged') private revision: number = 0;
  @State private count: number = 0;
  @State private index: number = 0;
  @State private kind: string = '';
  @State private time: string = '';
  @State private part: number = 0;
  @State private parts: number = 0;
  @State private chunk: string = '';
  @State private hint: string = '';
  @State private failed: boolean = false;
  private readonly scroller: Scroller = new Scroller();
  private visible: boolean = false;
  private sequence: number = 0;
  private replies: FineReply[] = [];
  // Only one reply is in memory, and only its current segment enters ArkUI state.
  private body: string = '';

  aboutToAppear(): void {
    this.visible = true;
    this.jobChanged();
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.sequence++;
    this.body = '';
    this.replies = [];
  }

  private jobChanged(): void {
    this.replies = [];
    this.historyChanged();
  }

  private historyChanged(): void {
    if (!this.visible) return;
    const current = this.replies[this.index];
    const job = fineJobs.list().find((item: FineJob) => item.id === this.jobId);
    this.replies = job?.replies?.map((row: FineReply): FineReply => {
      return { requestId: row.requestId, kind: row.kind, created: row.created, length: row.length };
    }) ?? [];
    this.count = this.replies.length;
    // Other jobs also publish progress. Keep the current reading position
    // when a new reply arrives or unrelated queue items change.
    if (current) {
      const position = this.replies.findIndex((row: FineReply) => row.requestId === current.requestId &&
        row.kind === current.kind && row.created === current.created && row.length === current.length);
      if (position >= 0) {
        this.index = position;
        return;
      }
    }
    void this.load(0);
  }

  private async load(index: number): Promise<void> {
    if (!this.visible || index < 0 || index >= Math.max(this.count, 1)) return;
    const sequence = ++this.sequence;
    if (this.chunk) this.scroller.scrollEdge(Edge.Top);
    this.index = index;
    this.body = '';
    this.chunk = '';
    this.part = 0;
    this.parts = 0;
    this.failed = false;
    const reply = this.replies[index];
    if (!reply) {
      this.kind = '';
      this.time = '';
      this.hint = '此任务没有保存的原始回复';
      return;
    }
    this.kind = replyKind(reply.kind);
    this.time = replyTime(reply.created);
    this.hint = '正在读取原始回复…';
    try {
      const body = await fineJobs.readReply(this.jobId, reply);
      if (sequence !== this.sequence || !this.visible) return;
      if (body.length !== reply.length) throw new Error();
      if (!body.length) {
        this.hint = '这条原始回复没有文字';
        return;
      }
      this.body = body;
      this.parts = Math.ceil(body.length / REPLY_CHUNK);
      this.hint = '';
      this.showPart(0);
    } catch (_) {
      if (sequence !== this.sequence || !this.visible) return;
      this.hint = '无法读取这条原始回复';
      this.failed = true;
    }
  }

  private showPart(part: number): void {
    if (!this.visible || !Number.isSafeInteger(part) || part < 0 || part >= this.parts) return;
    if (this.chunk) this.scroller.scrollEdge(Edge.Top);
    this.part = part;
    this.chunk = this.body.slice(replyBoundary(this.body, part), replyBoundary(this.body, part + 1));
  }

  @Builder
  private Step(label: string, enabled: () => boolean, action: () => void) {
    Button(label).constraintSize({ minHeight: 44 }).padding({ left: 10, right: 10 }).fontSize(14)
      .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
      .enabled(enabled()).onClick(action);
  }

  @Builder
  private History() {
    Row({ space: 8 }) {
      if (this.count > 1) {
        this.Step('上一条', () => this.index + 1 < this.count, () => { void this.load(this.index + 1); });
      }
      Column({ space: 4 }) {
        Text(this.kind + (this.count > 1 ? ' · ' + (this.count - this.index) + ' / ' + this.count : ''))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_primary'));
        Text(this.time).fontSize(12).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center);
      }.layoutWeight(1);
      if (this.count > 1) {
        this.Step('下一条', () => this.index > 0, () => { void this.load(this.index - 1); });
      }
    }.width('100%');
  }

  @Builder
  private Segments() {
    Row({ space: 8 }) {
      this.Step('上一段', () => this.part > 0, () => this.showPart(this.part - 1));
      Column() {
        Text('第 ' + (this.part + 1) + ' / ' + this.parts + ' 段')
          .fontSize(13).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center);
        if (this.parts > 4) {
          Slider({ min: 1, max: this.parts, step: 1, value: this.part + 1 })
            .width('100%').height(32).selectedColor('#C86B8C').showTips(true)
            .accessibilityText('跳转到指定段落')
            .onChange((value: number, mode: SliderChangeMode) => {
              if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.showPart(Math.round(value) - 1);
            });
        }
      }.layoutWeight(1);
      this.Step('下一段', () => this.part + 1 < this.parts, () => this.showPart(this.part + 1));
    }.width('100%');
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Text('原始回复').fontSize(20).fontWeight(FontWeight.Bold)
          .fontColor($r('sys.color.font_primary')).layoutWeight(1);
        Button('关闭', { type: ButtonType.Capsule })
          .constraintSize({ minHeight: 42 }).padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .fontSize(14).fontColor($r('sys.color.font_primary'))
          .backgroundColor($r('sys.color.comp_background_tertiary')).shadow({ radius: 0 })
          .onClick(() => this.onClose());
      }.width('100%');
      if (this.count > 0) {
        this.History();
      }
      if (this.chunk.length > 0) {
        Scroll(this.scroller) {
          Text(this.chunk).id('fine-reply-text').width('100%').fontSize(15).lineHeight(23)
            .fontColor($r('sys.color.font_primary')).wordBreak(WordBreak.BREAK_ALL)
            .copyOption(CopyOptions.LocalDevice).privacySensitive(true).padding(14);
        }
        .width('100%').layoutWeight(1).align(Alignment.TopStart)
        .backgroundColor($r('sys.color.comp_background_primary')).borderRadius(16).clip(true)
        .scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring);
      } else {
        Column({ space: 12 }) {
          Text(this.hint).fontSize(15).fontColor($r('sys.color.font_secondary')).textAlign(TextAlign.Center);
          if (this.failed) {
            Button('重新读取').constraintSize({ minHeight: 44 }).fontSize(14)
              .fontColor($r('sys.color.font_primary')).backgroundColor($r('sys.color.comp_background_tertiary'))
              .onClick(() => { void this.load(this.index); });
          }
        }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      }
      if (this.parts > 1) {
        this.Segments();
      }
    }
    .padding({ left: 18, right: 18, top: 16, bottom: 24 }).width('100%').height('100%');
  }
}
