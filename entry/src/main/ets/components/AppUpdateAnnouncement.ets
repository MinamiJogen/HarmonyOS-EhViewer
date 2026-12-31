import { uiMaterial } from '@kit.ArkUI';

export const APP_UPDATE_BANNER_MATERIAL: uiMaterial.Material = new uiMaterial.ImmersiveMaterial({
  style: uiMaterial.ImmersiveStyle.REGULAR,
  materialColor: 'rgba(244,202,217,0.78)',
  lightEffect: {}
});

@Component
export struct AppUpdateBanner {
  @Prop version: string = '';
  onDetails: () => void = (): void => {};
  onUpdate: () => void = (): void => {};
  onDismiss: () => void = (): void => {};

  build() {
    Column({ space: 6 }) {
      Row() {
        Text(`发现新版本 v${this.version}`)
          .layoutWeight(1)
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
          .fontColor('#50283A');
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(16)
            .fontColor(['#693A4F']);
        }
        .width(44)
        .height(44)
        .backgroundColor(Color.Transparent)
        .accessibilityText('关闭更新提示')
        .onClick(() => this.onDismiss());
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Row({ space: 8 }) {
        Button('查看详情', { type: ButtonType.Capsule })
          .layoutWeight(1)
          .height(44)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor('#693A4F')
          .backgroundColor('rgba(255,255,255,0.64)')
          .onClick(() => this.onDetails());
        Button('前往更新', { type: ButtonType.Capsule })
          .layoutWeight(1)
          .height(44)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor('#A85474')
          .onClick(() => this.onUpdate());
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 4, bottom: 12 });
  }
}

@Component
export struct AppUpdateDetails {
  @Prop publishedAt: string = '';
  @Prop notes: string = '';
  onUpdate: () => void = (): void => {};
  onIgnore: () => void = (): void => {};

  private publicationTime(): string {
    const date = new Date(this.publishedAt);
    if (!Number.isFinite(date.getTime())) {
      return '未知';
    }
    const hour = date.getHours().toString().padStart(2, '0');
    const minute = date.getMinutes().toString().padStart(2, '0');
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hour}:${minute}`;
  }

  build() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          Text(`发布时间 ${this.publicationTime()}`)
            .width('100%')
            .fontSize(13)
            .fontColor($r('sys.color.font_secondary'));
          Text(this.notes.trim().length > 0 ? this.notes : '暂无更新说明')
            .width('100%')
            .fontSize(15)
            .lineHeight(23)
            .fontColor($r('sys.color.font_primary'))
            .wordBreak(WordBreak.BREAK_WORD);
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 12 })
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Row({ space: 8 }) {
        Button('前往更新', { type: ButtonType.Capsule })
          .layoutWeight(1)
          .height(44)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor('#A85474')
          .onClick(() => this.onUpdate());
        Button('忽略这个版本', { type: ButtonType.Capsule })
          .layoutWeight(1)
          .height(44)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('sys.color.font_primary'))
          .backgroundColor('#F8E4ED')
          .onClick(() => this.onIgnore());
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 16 });
    }
    .width('100%')
    .height('100%');
  }
}
