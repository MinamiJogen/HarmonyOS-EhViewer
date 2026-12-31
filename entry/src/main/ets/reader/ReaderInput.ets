import inputConsumer from '@ohos.multimodalInput.inputConsumer';
import { KeyCode } from '@ohos.multimodalInput.keyCode';

// System volume events are subscribed only by a foreground reader. Unregister
// the exact callbacks we installed, never other pages' shortcuts.
export class ReaderInput {
  private connected: boolean = false;
  private lastPress: number = -170;
  private lastForward: boolean = false;
  private up: () => void = () => this.handle(false);
  private down: () => void = () => this.handle(true);
  private step: (forward: boolean) => void;

  constructor(step: (forward: boolean) => void) {
    this.step = step;
  }

  private handle(forward: boolean): void {
    if (!this.connected) return;
    const now = Date.now();
    const elapsed = now - this.lastPress;
    if (forward === this.lastForward && elapsed >= 0 && elapsed < 170) return;
    this.lastForward = forward;
    this.lastPress = now;
    this.step(forward);
  }

  enable(enabled: boolean): boolean {
    if (enabled === this.connected) return true;
    this.connected = enabled;
    if (enabled) {
      this.lastPress = -170;
      try {
        inputConsumer.on('keyPressed', { key: KeyCode.KEYCODE_VOLUME_UP, action: 1, isRepeat: true }, this.up);
        inputConsumer.on('keyPressed', { key: KeyCode.KEYCODE_VOLUME_DOWN, action: 1, isRepeat: true }, this.down);
        return true;
      } catch (_) {
        this.connected = false;
      }
    }
    try { inputConsumer.off('keyPressed', this.up); } catch (_) {}
    try { inputConsumer.off('keyPressed', this.down); } catch (_) {}
    return !enabled;
  }
}
