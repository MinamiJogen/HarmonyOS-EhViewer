import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { FineModel, validFineModel } from './FineBatchApi';

export interface FineService {
  key: string;
  model: string;
}

export function fineOutputPrice(model: FineModel): string {
  const price = model.price;
  return Number.isFinite(price) && price >= 0 ?
    '$' + (Number.isInteger(price * 100) ? price.toFixed(2) : price.toString()) + '/1M' : '价格未返回';
}

export function fineModelLabel(model: FineModel): string {
  return model.id + ' · ' + fineOutputPrice(model);
}

// Keep the alias specific to the destination. Other translation providers must never inherit this key.
function fineKeyRecord(): asset.AssetMap {
  const record: asset.AssetMap = new Map();
  record.set(asset.Tag.ALIAS, new util.TextEncoder().encodeInto('eharmony.grok-batch.fine.key.v1'));
  return record;
}

function validKey(value: string): boolean {
  // Asset Store accepts up to 1024 bytes. A bearer token must not include whitespace or controls.
  return value.length <= 1024 && /^[!-~]+$/.test(value) && !/^(?:sk-|key-)/i.test(value);
}

async function queryFineKey(type: asset.ReturnType): Promise<asset.AssetMap | undefined> {
  try {
    const query = fineKeyRecord();
    query.set(asset.Tag.RETURN_TYPE, type);
    const rows = await asset.query(query);
    return rows[0];
  } catch (error) {
    const code = (error as BusinessError).code;
    if (code === asset.ErrorCode.NOT_FOUND) return undefined;
    if (code === asset.ErrorCode.STATUS_MISMATCH) throw new Error('请解锁设备后再读取 API Key');
    throw new Error('无法从系统凭据库读取 API Key，请稍后再试');
  }
}

export async function hasFineKey(): Promise<boolean> {
  return !!await queryFineKey(asset.ReturnType.ATTRIBUTES);
}

export async function readFineKey(): Promise<string> {
  return (await readFineService()).key;
}

// Fetch the selection and key from the same asset snapshot. Older keys
// have no model tag and default to the first eligible model on discovery.
export async function readFineService(): Promise<FineService> {
  const row = await queryFineKey(asset.ReturnType.ALL);
  if (!row) return { key: '', model: '' };
  const secret = row.get(asset.Tag.SECRET);
  if (secret instanceof Uint8Array) {
    try {
      const key = util.TextDecoder.create('utf-8').decodeToString(secret);
      if (validKey(key)) {
        const label = row.get(asset.Tag.DATA_LABEL_NORMAL_1);
        const model = label instanceof Uint8Array ? util.TextDecoder.create('utf-8').decodeToString(label) : '';
        return { key, model };
      }
    } catch (_) {
      // Do not include decoder or platform errors in a notification or log.
    } finally {
      secret.fill(0);
    }
  }
  throw new Error('已保存的 API Key 无法读取，请到翻译服务中更换');
}

export async function saveFineKey(value: string, model: string = 'grok-4.7'): Promise<void> {
  const key = value.trim();
  if (!validKey(key)) throw new Error('请输入完整的 Grok API Key，请勿使用其他服务的密钥或包含空格、换行');
  if (!validFineModel(model)) throw new Error('请选择可用的精翻模型');
  const secret = new util.TextEncoder().encodeInto(key);
  try {
    const record = fineKeyRecord();
    record.set(asset.Tag.SECRET, secret);
    record.set(asset.Tag.DATA_LABEL_NORMAL_1, new util.TextEncoder().encodeInto(model));
    record.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED);
    record.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    record.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(record);
  } catch (_) {
    throw new Error('无法将 API Key 保存到系统凭据库，请解锁设备后重试');
  } finally {
    secret.fill(0);
  }
}

// A dropdown change edits only the metadata. Never re-add a key which was
// removed or replaced while the service card was open in another window.
export async function saveFineModel(model: string): Promise<void> {
  if (!validFineModel(model)) throw new Error('请选择可用的精翻模型');
  try {
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.DATA_LABEL_NORMAL_1, new util.TextEncoder().encodeInto(model));
    await asset.update(fineKeyRecord(), attributes);
  } catch (_) {
    throw new Error('无法保存精翻模型，请重新检查 API Key 后再试');
  }
}

export async function removeFineKey(): Promise<void> {
  try {
    await asset.remove(fineKeyRecord());
  } catch (error) {
    if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
      throw new Error('无法从系统凭据库移除 API Key，请稍后再试');
    }
  }
}
