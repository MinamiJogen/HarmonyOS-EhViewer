import { promptAction, UIContext } from '@kit.ArkUI';
import { IMMERSIVE_DIALOG_MATERIAL } from '../../styles/ImmersiveMaterials';
import { FineIntro } from './FineIntro';
import { FINE_PUBLIC_NOTICE } from './FineNotice';

export interface FineConfirmOptions {
  accept: string;
  onAccept: () => void;
  onCancel?: () => void;
  hint?: string;
  files?: boolean;
  reuse?: boolean;
}

// Keep one controller per presentation, including consecutive language and upload prompts.
export class FineDialog {
  readonly options: FineConfirmOptions;
  private readonly controller: promptAction.DialogController = new promptAction.DialogController();
  private settled: boolean = false;

  constructor(options: FineConfirmOptions) {
    this.options = options;
  }

  open(ui: UIContext, builder: CustomBuilder): void {
    const failed = (): void => {
      if (this.settled) return;
      this.cancel();
      ui.getPromptAction().showToast({ message: '无法打开精翻确认框，请稍后重试' });
    };
    try {
      ui.getPromptAction().presentCustomDialog(builder, this.controller, {
        alignment: DialogAlignment.Center,
        systemMaterial: IMMERSIVE_DIALOG_MATERIAL,
        isModal: true,
        autoCancel: true,
        onWillDisappear: (): void => this.cancel()
      }).catch(failed);
    } catch (_) {
      failed();
    }
  }

  private cancel(): void {
    if (this.settled) return;
    this.settled = true;
    this.options.onCancel?.();
  }

  choose(accepted: boolean): void {
    if (this.settled) return;
    // Closing can dispatch onWillDisappear synchronously. A positive tap must win
    // that race, and a second tap must never submit another translation.
    this.settled = true;
    try {
      this.controller.close();
    } catch (_) {
      this.settled = false;
      return;
    }
    if (accepted) this.options.onAccept();
    else this.options.onCancel?.();
  }
}

@Builder
function FineDialogAction(dialog: FineDialog, label: string, primary: boolean): void {
  Button(label, { type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL })
    .layoutWeight(primary && dialog.options.files ? 1.55 : 1)
    .height(44).padding({ left: 4, right: 4 })
    .fontSize(15).maxFontScale(1.3).fontWeight(FontWeight.Medium)
    .fontColor(primary ? Color.White : $r('sys.color.font_primary'))
    .backgroundColor(primary ? '#B64970' : $r('sys.color.comp_background_tertiary'))
    .shadow({ radius: 0 })
    .onClick(() => dialog.choose(primary));
}

@Builder
export function FineConfirmPanel(dialog: FineDialog): void {
  Column() {
    Scroll() {
      Column({ space: 12 }) {
        FineIntro({ dialog: true, reuseOnly: dialog.options.reuse ?? false });
        if (dialog.options.hint) {
          Text(dialog.options.hint)
            .width('100%').fontSize(14).lineHeight('21fp')
            .fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_primary'));
        }
        if (dialog.options.files) {
          Text(FINE_PUBLIC_NOTICE)
            .width('100%').fontSize(14).lineHeight('21fp')
            .fontColor($r('app.color.fine_model_selected'));
        }
      }.width('100%').alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .constraintSize({ maxHeight: 'calc(100% - 64vp)' })
    .scrollBar(BarState.Off);
    Row({ space: 12 }) {
      FineDialogAction(dialog, '取消', false);
      FineDialogAction(dialog, dialog.options.files ? '同意使用公开链接' : dialog.options.accept, true);
    }.width('100%').padding({ top: 20 });
  }
  .width('100%')
  .padding({ left: 22, right: 22, top: 24, bottom: 18 });
}
