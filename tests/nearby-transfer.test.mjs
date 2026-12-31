import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

const read = file => readFileSync(new URL('../entry/src/main/ets/library/' + file + '.ets', import.meta.url), 'utf8');
const production = stripTypeScriptTypes((read('NearbyProtocol') + '\n' + read('NearbySession') +
  '\n({ NearbySession, NearbyFrame, frameHeader, normalizedCode, newPairingCode, p2pAddress, p2pPeer, BACKUP_LIMIT })')
  .replace(/^import [\s\S]+?;\n/gm, '').replace(/^export /gm, ''));

// Supply the SDK boundary, then execute the actual ArkTS framing, key
// derivation, state machine and cleanup against a fragmented in-memory link.
const cryptoFramework = {
  CryptoMode: { ENCRYPT_MODE: 1, DECRYPT_MODE: 2 },
  createRandom: () => ({ generateRandomSync: size => ({ data: randomBytes(size) }) }),
  createKdf(alg) {
    assert.equal(alg, 'PBKDF2|SHA256');
    return { generateSecret: async spec => ({ data: pbkdf2Sync(spec.password, spec.salt, spec.iterations, spec.keySize, 'sha256') }) };
  },
  createSymKeyGenerator(alg) {
    assert.equal(alg, 'AES256');
    return { convertKey: async result => ({ key: Buffer.from(result.data), clearMem() { this.key.fill(0); } }) };
  },
  createCipher(alg) {
    assert.equal(alg, 'AES256|GCM|NoPadding');
    let cipher;
    let encrypt;
    return {
      async init(mode, key, spec) {
        encrypt = mode === 1;
        cipher = (encrypt ? createCipheriv : createDecipheriv)('aes-256-gcm', key.key, spec.iv.data);
        cipher.setAAD(spec.aad.data);
        if (!encrypt) cipher.setAuthTag(spec.authTag.data);
      },
      async doFinal(input) {
        const out = [cipher.update(input.data), cipher.final()];
        if (encrypt) out.push(cipher.getAuthTag());
        return { data: Buffer.concat(out) };
      }
    };
  }
};
const util = {
  TextEncoder: class { encodeInto(str) { return new TextEncoder().encode(str); } },
  TextDecoder: { create: charset => new TextDecoderAdapter(charset) }
};
class TextDecoderAdapter extends TextDecoder {
  decodeToString(input) { return this.decode(input); }
}
const load = (socket = {}, wifiManager = {}) => vm.runInNewContext(production,
  { util, socket, cryptoFramework, setTimeout, clearTimeout, wifiManager, ArrayBuffer, DataView, Uint8Array });

test('codes use 16 unambiguous characters and both endpoints must be on the private P2P subnet', () => {
  const { normalizedCode, newPairingCode, p2pAddress, p2pPeer } = load();
  for (let i = 0; i < 100; i++) {
    const code = newPairingCode();
    assert.equal(code.length, 16);
    assert.equal(normalizedCode(code.toLowerCase().match(/..../g).join(' - ')), code);
  }
  for (const code of ['123', '', 'O'.repeat(16), 'I'.repeat(16), '0'.repeat(16), 'B'.repeat(17)]) {
    assert.equal(normalizedCode(code), '');
  }
  assert.ok(p2pPeer('192.168.49.1', '192.168.49.20'));
  assert.equal(p2pPeer('192.168.49.1', '192.168.49.1'), false);
  assert.equal(p2pPeer('192.168.49.1', '192.168.48.20'), false);
  for (const ip of ['0.0.0.0', '127.0.0.1', '192.168.49.255', '172.32.1.1', '10.1.1.01', '10.2.2.300', '1.2.3.4']) {
    assert.equal(p2pAddress(ip), false);
  }
});

test('framing tolerates partial headers, caps allocations and disallows extra frames', () => {
  const { NearbyFrame, frameHeader } = load();
  const bytes = Uint8Array.of(0, 0, 0, 3, 7, 8, 9);
  for (let at = 0; at < bytes.length; at++) {
    const frame = new NearbyFrame(3);
    assert.equal(frame.push(bytes.slice(0, at).buffer), undefined);
    assert.deepEqual([...frame.push(bytes.slice(at).buffer)], [7, 8, 9]);
    assert.throws(() => frame.push(bytes.buffer));
  }
  assert.throws(() => new NearbyFrame(8).push(frameHeader(0)));
  assert.throws(() => new NearbyFrame(8).push(frameHeader(0xffffffff)));
  assert.throws(() => new NearbyFrame(8).push(Uint8Array.of(0, 0, 0, 1, 1, 2).buffer));
});

function fakeWifi(owner, linked = false) {
  const calls = [];
  return {
    calls, P2pConnectState: { CONNECTED: 1 }, P2pDeviceStatus: { AVAILABLE: 3 }, GroupOwnerBand: { GO_BAND_AUTO: 0 },
    getP2pLinkedInfo: async () => ({ connectState: Number(linked), isGroupOwner: owner }),
    getCurrentGroup: async () => ({ isP2pGo: owner, goIpAddress: '192.168.49.1' }),
    getP2pPeerDevices: async () => [{ deviceName: 'test', deviceAddress: 'peer', deviceStatus: 3 }],
    getP2pLocalDevice: async () => ({ deviceName: 'test' }),
    createGroup(config) { assert.equal(config.netId, -1); linked = true; calls.push('create'); },
    p2pConnect(config) { assert.equal(config.deviceAddress, 'peer'); linked = true; calls.push('join'); },
    startDiscoverDevices() { calls.push('scan'); },
    stopDiscoverDevices() { calls.push('stop'); },
    removeGroup() { calls.push('remove'); },
    p2pCancelConnect() { calls.push('cancel'); }
  };
}

test('a preexisting P2P group is left untouched and cancelling discovery stops scanning', async () => {
  const existing = fakeWifi(true, true);
  const old = new (load({}, existing).NearbySession)({ complete: message => assert.match(message, /使用中/) });
  await old.start(true);
  old.close();
  assert.deepEqual(existing.calls, []);
  const current = fakeWifi(false);
  const active = new (load({}, current).NearbySession)({ status() {}, devices() { active.close(); } });
  active.delay = async () => {};
  await active.start(false);
  active.close();
  assert.deepEqual(current.calls, ['scan', 'stop']);
});

async function transfer(t, wrongCode = false) {
  const listener = new EventEmitter();
  const client = new EventEmitter();
  const peer = new EventEmitter();
  const sent = [];
  const receiverWifi = fakeWifi(true);
  const senderWifi = fakeWifi(false);
  const sockets = {
    constructTCPSocketServerInstance: () => listener,
    constructTCPSocketInstance: () => client
  };
  const address = { address: '192.168.49.20' };
  peer.getRemoteAddress = client.getLocalAddress = async () => address;
  listener.listen = async local => { assert.equal(local.address, '192.168.49.1'); };
  listener.close = async () => {};
  client.connect = async options => {
    assert.equal(options.address.address, '192.168.49.1');
    listener.emit('connect', peer);
  };
  for (const [a, b] of [[client, peer], [peer, client]]) {
    a.close = async () => { setImmediate(() => b.emit('close')); };
    a.send = async ({ data }) => {
      if (a === client) sent.push(Buffer.from(data));
      b.emit('message', { message: data.slice(0, 2) });
      b.emit('message', { message: data.slice(2) });
    };
  }
  const payload = JSON.stringify({ format: 'E-Harmony/1', bookmarks: ['测试书签'.repeat(20000)] });
  let code;
  let receiver, sender;
  let received = '';
  const outcomes = [];
  const done = Promise.withResolvers();
  const complete = (message, json) => {
    if (json) received = json;
    outcomes.push(message);
    if (outcomes.length === 2) done.resolve();
  };
  receiver = new (load(sockets, receiverWifi).NearbySession)({
    ready: (_name, value) => { code = value; }, status() {}, complete
  });
  sender = new (load(sockets, senderWifi).NearbySession)({
    devices: ([device]) => {
      const bad = (code[0] === 'A' ? 'B' : 'A') + code.slice(1);
      void sender.sendTo(device, wrongCode ? bad : code, payload);
    },
    status() {}, complete
  });
  t.after(() => { sender.close(); receiver.close(); });
  sender.delay = receiver.delay = async () => {};
  await receiver.start(true);
  assert.ok(code);
  await sender.start(false);
  await done.promise;
  assert.deepEqual(receiverWifi.calls, ['create', 'remove']);
  assert.deepEqual(senderWifi.calls, ['scan', 'stop', 'join', 'remove']);
  assert.ok(!Buffer.concat(sent).includes('测试书签'));
  assert.ok(!Buffer.concat(sent).includes(code));
  if (wrongCode) {
    assert.equal(sent.length, 0);
    assert.equal(received, '');
    assert.ok(outcomes.some(msg => msg.includes('校验失败')));
  } else {
    assert.ok(sent.length > 3);
    assert.equal(received, payload);
    assert.ok(outcomes.some(msg => msg.includes('已发送')));
  }
}

test('one-use pairing sends an authenticated multi-chunk backup and waits for confirmation', { timeout: 5000 },
  t => transfer(t));
test('a mismatched pairing code releases no backup bytes', { timeout: 5000 }, t => transfer(t, true));
