import { fileUri } from '@kit.CoreFileKit';
import { downloadedCoverPath } from './GalleryDownloadDirectory';
import { publicDownloadFileUri } from './PublicDownloadDirectory';

@Component
export struct DownloadedGalleryCover {
  @Prop @Watch('reloadCover') directory: string = '';
  @Prop fallbackUrl: string = '';
  @Prop coverHeight: number = 154;
  imageUrlForCover: (url: string) => string = (url: string): string => url;
  @State private localPath: string = '';
  @State private searching: boolean = true;
  private generation: number = 0;

  aboutToAppear(): void {
    this.reloadCover();
  }

  aboutToDisappear(): void {
    this.generation++;
  }

  private reloadCover(): void {
    this.localPath = '';
    void this.findCover('');
  }

  private async findCover(afterPath: string): Promise<void> {
    const generation = ++this.generation;
    this.searching = true;
    const path = await downloadedCoverPath(this.directory, afterPath);
    if (generation === this.generation) {
      this.localPath = path;
      this.searching = false;
    }
  }

  build() {
    Stack() {
      if (this.localPath.length > 0) {
        ForEach([this.localPath], (path: string) => {
          Image(publicDownloadFileUri(path) || fileUri.getUriFromPath(path))
            .width('100%')
            .height('100%')
            .objectFit(ImageFit.Cover)
            .onError(() => {
              if (!this.searching && path === this.localPath) {
                void this.findCover(path);
              }
            });
        }, (path: string): string => path);
      } else if (!this.searching && this.fallbackUrl.length > 0) {
        Image(this.imageUrlForCover(this.fallbackUrl))
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover);
      } else if (!this.searching) {
        Text('无封面')
          .fontSize(12)
          .fontColor('#9A7D8A');
      }
    }
    .width('100%')
    .height(this.coverHeight)
    .backgroundColor('#F3E3EA')
    .borderRadius(8)
    .clip(true);
  }
}
