import { NativeGalleryPreview } from '../../ehviewer/EhNative';
import { IMMERSIVE_MENU_MATERIAL } from '../../styles/ImmersiveMaterials';

@Component
export struct ReaderSeekPreview {
  @Prop page: number = 0;
  @Prop src: string = '';
  @Prop preview?: NativeGalleryPreview = undefined;
  @State private bitmapWidth: number = 0;
  @State private bitmapHeight: number = 0;

  private ratio(): number {
    if (this.preview && this.preview.thumbWidth > 0 && this.preview.thumbHeight > 0) {
      return Math.min(100 / this.preview.thumbWidth, 114 / this.preview.thumbHeight);
    }
    return 1;
  }

  build() {
    Column({ space: 5 }) {
      if (!this.src) {
        LoadingProgress().width(32).height(32).color('#C86B8C');
      } else if (this.preview && this.preview.thumbWidth > 0 && this.preview.thumbHeight > 0) {
        Stack({ alignContent: Alignment.TopStart }) {
          Image(this.src)
            .width(Math.max(1, this.bitmapWidth * this.ratio()))
            .height(Math.max(1, this.bitmapHeight * this.ratio()))
            .objectFit(ImageFit.Fill)
            .position({ x: -this.preview.thumbOffsetX * this.ratio(), y: -this.preview.thumbOffsetY * this.ratio() })
            .onComplete((event) => {
              if (event && event.width > 0 && event.height > 0) {
                this.bitmapWidth = event.width;
                this.bitmapHeight = event.height;
              }
            });
        }.width(this.preview.thumbWidth * this.ratio()).height(this.preview.thumbHeight * this.ratio())
        .clip(true).borderRadius(8);
      } else {
        Image(this.src).width(100).height(114).objectFit(ImageFit.Contain).borderRadius(8);
      }
      Text('第 ' + (this.page + 1) + ' 页').fontSize(12).fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary'));
    }.padding(8).borderRadius(14).systemMaterial(IMMERSIVE_MENU_MATERIAL)
    .hitTestBehavior(HitTestMode.None)
    .transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 12 }))
      .animation({ duration: 160, curve: Curve.EaseOut }));
  }
}
