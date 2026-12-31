import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const source = read('FineNotice');
const names = [...source.matchAll(/export const (\w+):/g)].map(m => m[1]);
export const fineNotices = vm.runInNewContext(stripTypeScriptTypes(source.replace(/^export /gm, '') +
  '\n({' + names.join(',') + '})'));

// Run the actual one-shot decision logic with a controller that dismisses
// synchronously. ArkUI layout is checked separately in the compiled HAP.
const controls = read('FineConfirmDialog').split('@Builder')[0].replace(/^import .*;$/gm, '').replace(/^export /gm, '');
export const DialogSession = vm.runInNewContext(stripTypeScriptTypes(controls + '\nFineDialog'), {
  DialogAlignment: {}, IMMERSIVE_DIALOG_MATERIAL: {},
  promptAction: { DialogController: class { close() { this.onDismiss(); } } }
});
export class FineDialog extends DialogSession {
  open(ui) {
    const options = this.options;
    super.open({getPromptAction: () => ({
      presentCustomDialog: async (_, controller, events) => {
        controller.onDismiss = events.onWillDisappear;
        ui.showAlertDialog({
          ...options,
          cancel: controller.onDismiss, onDidDisappear: controller.onDismiss,
          buttons: [{value:'取消',action:()=>this.choose(false)}, {value:options.accept,action:()=>this.choose(true)}]
        });
      }
    })}, () => {});
  }
}

export function assertFineIntro(dialog) {
  assert.equal(fineNotices.FINE_SERVICE_NAME, 'Grok 画廊精翻 Beta');
  assert.equal(fineNotices.FINE_TARGET, '翻译至简体中文');
  assert.equal(typeof dialog.onAccept, 'function');
  assert.ok(!dialog.reuse);
  assert.ok(!dialog.message, 'no extra paragraph below the four rows');
}
