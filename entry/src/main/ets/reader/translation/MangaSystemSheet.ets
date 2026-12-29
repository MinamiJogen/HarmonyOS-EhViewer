import { pasteboard } from '@kit.BasicServicesKit';
import { MangaPage } from './MangaSession';
import { numberedSource } from './MangaText';

// Preserve all system items, including Copy when Translation isn't offered.
function translationFirst(items: TextMenuItem[]): TextMenuItem[] {
  const result = items.slice();
  const pos = result.findIndex((item: TextMenuItem) => item.id.equals(TextMenuItemId.TRANSLATE));
  if (pos > 0) result.unshift(result.splice(pos, 1)[0]);
  return result;
}

@Component
export struct MangaSystemSheet {
  source: MangaPage = new MangaPage();
  @State text: string = '';
  onApply: (source: MangaPage, text: string) => string = () => '';
  @State private error: string = '';
  private controller: TextController = new TextController();
  private menu: EditMenuOptions = {
    onCreateMenu: translationFirst,
    onMenuItemClick: (): boolean => false
  };
  private revision: number = 0;

  aboutToDisappear(): void {
    this.revision++;
  }

  private async paste(result: PasteButtonOnClickResult): Promise<void> {
    if (result !== PasteButtonOnClickResult.SUCCESS) {
      this.error = '请长按下方输入框粘贴译文';
      return;
    }
    const request = ++this.revision;
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      if (request !== this.revision) return;
      const value = data.getPrimaryText()?.trim() ?? '';
      if (!value || value.length > 16000) {
        this.error = '请粘贴本页译文，最多 16000 个字符';
        return;
      }
      this.text = value;
      this.error = '';
    } catch (_) {
      if (request === this.revision) this.error = '请长按下方输入框粘贴译文';
    }
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Text('系统选词翻译')
          .fontSize(20)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('sys.color.font_primary'));
        Text('选中原文后点系统菜单的「翻译」，复制译文并粘贴到下方。系统翻译可能联网，需离线时请断网使用小艺文本翻译包。')
          .fontSize(13)
          .lineHeight(20)
          .fontColor($r('sys.color.font_secondary'));
        Row() {
          Text('原文 · ' + this.source.regions.length + ' 段')
            .layoutWeight(1)
            .fontWeight(FontWeight.Medium)
            .fontSize(15)
            .fontColor($r('sys.color.font_primary'));
          Button('选中全部原文')
            .fontSize(14)
            .height(36)
            .fontColor($r('sys.color.font_primary'))
            .backgroundColor($r('sys.color.comp_background_tertiary'))
            .onClick(() => {
              this.controller.setTextSelection(0, numberedSource(this.source.regions).length,
                { menuPolicy: MenuPolicy.SHOW });
            });
        }
        .width('100%');
        Text(numberedSource(this.source.regions), { controller: this.controller })
          .width('100%')
          .copyOption(CopyOptions.LocalDevice)
          .editMenuOptions(this.menu)
          .fontSize(16)
          .lineHeight(24)
          .fontColor($r('sys.color.font_primary'));
        Row() {
          Text(this.source.regions.length === 1 ? '译文' : '译文 · 保留每行编号')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary'))
            .layoutWeight(1);
          PasteButton()
            .onClick((_: ClickEvent, result: PasteButtonOnClickResult) => {
              void this.paste(result);
            });
        }
        .width('100%');
        TextArea({
          text: this.text,
          placeholder: this.source.regions.length === 1 ? '粘贴或输入译文' : '[1] 第一段译文\n[2] 第二段译文'
        })
          .width('100%')
          .height(130)
          .maxLength(16000)
          .fontSize(16)
          .copyOption(CopyOptions.LocalDevice)
          .onChange((value: string) => {
            this.revision++;
            this.text = value;
            this.error = '';
          });
        if (this.error) {
          Text(this.error)
            .fontSize(13)
            .fontColor($r('sys.color.font_emphasize'));
        }
        Button('嵌入本页')
          .width('100%')
          .height(44)
          .enabled(this.text.trim().length > 0)
          .backgroundColor('#B64970')
          .fontColor(Color.White)
          .onClick(() => {
            this.revision++;
            this.error = this.onApply(this.source, this.text);
          });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 20, right: 20, top: 16, bottom: 32 });
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top);
  }
}
