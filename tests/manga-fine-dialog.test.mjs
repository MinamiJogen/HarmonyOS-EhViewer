import assert from 'node:assert/strict';
import test from 'node:test';
import { DialogSession } from './fine-notice-fixture.mjs';

function show(mode) {
  const calls = [];
  let dismiss;
  const session = new DialogSession({
    accept: '确认提交',
    onAccept: () => calls.push('submit'),
    onCancel: () => calls.push('cancel')
  });
  session.open({getPromptAction: () => ({
    presentCustomDialog(builder, controller, options) {
      if (mode === 'error') throw new Error();
      if (mode === 'rejected') return Promise.reject(new Error());
      dismiss = options.onWillDisappear;
      controller.onDismiss = dismiss;
      builder();
      return Promise.resolve(1);
    },
    showToast: () => calls.push('toast')
  })}, () => calls.push('render'));
  return {calls, session, dismiss};
}

test('the first decision wins, including a system back or mask dismissal during dialog animation', () => {
  for (const choice of ['cancel', 'accept', 'back']) {
    const {session, calls, dismiss} = show();
    if (choice === 'back') dismiss();
    else session.choose(choice === 'accept');
    dismiss();
    session.choose(true);
    session.choose(false);
    assert.deepEqual(calls, ['render', choice === 'accept' ? 'submit' : 'cancel']);
  }
});

test('a failed native presentation releases pending language and download decisions without submitting', async () => {
  for (const mode of ['error', 'rejected']) {
    const {session, calls} = show(mode);
    await new Promise(resolve => setImmediate(resolve));
    session.choose(true);
    assert.deepEqual(calls, ['cancel', 'toast']);
  }
});
