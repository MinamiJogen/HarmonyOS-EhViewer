import {
  FINE_CONTENT_NOTICE, FINE_QUEUE_NOTICE, FINE_SERVICE_NAME, FINE_STABILITY_NOTICE, FINE_TARGET, FINE_USAGE_NOTICE
} from './FineNotice';

@Component
export struct FineIntro {
  @Prop status: string = '';
  @Prop dialog: boolean = false;
  @Prop reuseOnly: boolean = false;

  @Builder
  private Notice(icon: Resource, text: string): void {
    Row({ space: 10 }) {
      SymbolGlyph(icon)
        .fontSize(16)
        .fontColor([$r('app.color.fine_model_selected')])
        .width(20)
        .margin({ top: 2 })
        .accessibilityLevel('no');
      Text(text)
        .layoutWeight(1)
        .fontSize(this.dialog ? 14 : 13)
        .lineHeight(this.dialog ? '21fp' : '20fp')
        .lineBreakStrategy(LineBreakStrategy.BALANCED)
        .fontColor($r('sys.color.font_secondary'))
        .textAlign(TextAlign.Start);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Column({ space: this.dialog ? 20 : 16 }) {
      Row({ space: 12 }) {
        Image($r('app.media.grok_mark'))
          .width(32).height(32)
          .objectFit(ImageFit.Contain)
          .fillColor($r('sys.color.font_primary'))
          .accessibilityLevel('no');
        Column({ space: 3 }) {
          Text(FINE_SERVICE_NAME)
            .fontSize(this.dialog ? 20 : 18).fontWeight(FontWeight.Bold)
            .fontColor($r('sys.color.font_primary'));
          Row({ space: 6 }) {
            Text(FINE_TARGET)
              .layoutWeight(1).fontSize(13)
              .fontColor($r('sys.color.font_secondary'));
            if (this.status) {
              Text(this.status)
                .fontSize(12)
                .fontColor($r('sys.color.font_secondary'));
            }
          }.width('100%');
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }.width('100%');
      if (!this.reuseOnly) {
        Column({ space: this.dialog ? 12 : 10 }) {
          this.Notice($r('sys.symbol.info_circle'), FINE_STABILITY_NOTICE);
          this.Notice($r('sys.symbol.wallet'), FINE_USAGE_NOTICE);
          this.Notice($r('sys.symbol.info_shield'), FINE_CONTENT_NOTICE);
          this.Notice($r('sys.symbol.clock'), FINE_QUEUE_NOTICE);
        }.width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
