import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';

export const BACKUP_LIMIT: number = 8 * 1024 * 1024;
export const SEALED_LIMIT: number = BACKUP_LIMIT + 28;
export const SALT_SIZE: number = 16;
const PAIRING_ALPHABET: string = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomBytes(count: number): Uint8Array {
  return cryptoFramework.createRandom().generateRandomSync(count).data;
}

export function newPairingCode(): string {
  const bytes = randomBytes(16);
  let result = '';
  for (let i = 0; i < bytes.length; ++i) {
    result += PAIRING_ALPHABET.charAt(bytes[i] & 31);
  }
  return result;
}

export function normalizedCode(value: string): string {
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{16}$/.test(code) ? code : '';
}

export function p2pAddress(value: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return false;
  }
  const ip = value.split('.').map((part: string) => Number(part));
  if (value !== ip.join('.') || ip.some((octet: number) => octet > 255) || ip[3] === 0 || ip[3] === 255) {
    return false;
  }
  return ip[0] === 10 || ip[0] === 192 && ip[1] === 168 || ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31;
}

export function p2pPeer(owner: string, peer: string): boolean {
  return owner !== peer && p2pAddress(owner) && p2pAddress(peer) && peer.startsWith(owner.slice(0, owner.lastIndexOf('.') + 1));
}

export function joinBytes(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

export function frameHeader(size: number): ArrayBuffer {
  const header = new ArrayBuffer(4);
  new DataView(header).setUint32(0, size, false);
  return header;
}

// Exactly one inbound frame is allowed per protocol step. Check its announced
// size before allocation and reject trailing bytes, including pipelined frames.
export class NearbyFrame {
  private limit: number;
  private header: Uint8Array = new Uint8Array(4);
  private content: Uint8Array = new Uint8Array(0);
  private offset: number = 0;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(input: ArrayBuffer): Uint8Array | undefined {
    const bytes = new Uint8Array(input);
    let pos = 0;
    if (this.offset < 4) {
      pos = Math.min(bytes.length, 4 - this.offset);
      this.header.set(bytes.subarray(0, pos), this.offset);
      this.offset += pos;
      if (this.offset < 4) {
        return undefined;
      }
      const size = new DataView(this.header.buffer).getUint32(0, false);
      if (size < 1 || size > this.limit) {
        throw new Error('无效的传输长度');
      }
      this.content = new Uint8Array(size);
    }
    if (bytes.length - pos > this.content.length - (this.offset - 4)) {
      throw new Error('意外的后续数据');
    }
    this.content.set(bytes.subarray(pos), this.offset - 4);
    this.offset += bytes.length - pos;
    return this.offset === this.content.length + 4 ? this.content : undefined;
  }
}

export function utf8(text: string): Uint8Array {
  return new util.TextEncoder().encodeInto(text);
}

export async function sessionKey(code: string, salt: Uint8Array): Promise<cryptoFramework.SymKey> {
  if (normalizedCode(code) !== code || !code || salt.length !== SALT_SIZE) {
    throw new Error('无效的配对信息');
  }
  const spec: cryptoFramework.PBKDF2Spec = {
    algName: 'PBKDF2', password: code, salt, iterations: 210000, keySize: 32
  };
  const secret = await cryptoFramework.createKdf('PBKDF2|SHA256').generateSecret(spec);
  try {
    return await cryptoFramework.createSymKeyGenerator('AES256').convertKey(secret);
  } finally {
    secret.data.fill(0);
  }
}

function gcmParams(kind: string, iv: Uint8Array, tag: Uint8Array): cryptoFramework.GcmParamsSpec {
  return {
    algName: 'GcmParamsSpec', iv: { data: iv }, aad: { data: utf8('E-Harmony/1:' + kind) }, authTag: { data: tag }
  };
}

export async function seal(key: cryptoFramework.SymKey, kind: string, data: Uint8Array): Promise<Uint8Array> {
  if (!data.length || data.length > BACKUP_LIMIT) {
    throw new Error('备份为空或超过 8 MB');
  }
  const iv = randomBytes(12);
  const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
  await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, key, gcmParams(kind, iv, new Uint8Array(16)));
  return joinBytes(iv, (await cipher.doFinal({ data })).data);
}

export async function unseal(key: cryptoFramework.SymKey, kind: string, bytes: Uint8Array): Promise<string> {
  if (bytes.length <= 28 || bytes.length > SEALED_LIMIT) {
    throw new Error('备份长度异常');
  }
  const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
  const params = gcmParams(kind, bytes.slice(0, 12), bytes.slice(-16));
  await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, key, params);
  const result = await cipher.doFinal({ data: bytes.slice(12, -16) });
  return util.TextDecoder.create('utf-8').decodeToString(result.data);
}
