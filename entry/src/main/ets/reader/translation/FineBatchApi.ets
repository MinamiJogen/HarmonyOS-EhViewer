import { buffer } from '@kit.ArkTS';
import http from '@ohos.net.http';

// https://docs.grok.com/developers/advanced-api-usage/batch-api
// https://docs.grok.com/developers/rest-api-reference/inference/batches
// https://docs.grok.com/developers/files/public-urls
const BASE: string = 'https://api.grok.com/v1';
const MAX_REQUEST_BYTES: number = 25000000;
const FILE_TTL: number = 86400;
const IMAGE_TTL: number = 48 * 3600;

export interface BatchStatus {
  total: number;
  pending: number;
  success?: number;
  errors?: number;
  cancelled: number;
  expiresAt: number;
  stopped?: boolean;
  failedFile?: boolean;
}

export interface BatchAnswer {
  requestId: string;
  text: string;
  refusal: boolean;
  error: string;
  tokens: number;
  usd: number;
  tooLarge?: boolean;
}

export interface FineModel {
  id: string;
  price: number; // Standard short-context output USD per million tokens, or -1 if not reported.
  context: number;
}

interface ModelInfo {
  id: string;
  aliases?: string[];
  input_modalities?: string[];
  output_modalities?: string[];
  completion_text_token_price?: number;
  context_length?: number;
}

interface ModelList {
  data?: ModelInfo[];
  models?: ModelInfo[];
}

interface TransportError {
  code?: number;
}

interface BatchState {
  num_requests: number;
  num_pending: number;
  num_success?: number;
  num_error?: number;
  num_cancelled?: number;
}

interface Batch {
  batch_id: string;
  name?: string;
  input_file_id?: string;
  cancel_time?: string;
  cancel_by_xai_message?: string;
  expire_time?: string;
  expires_at?: string | number;
  state: BatchState;
}

interface FileReceipt {
  id: string;
  filename: string;
  bytes: number;
  created_at: number;
  expires_at: number;
}

export interface FineImageUpload {
  id: string;
  expiresAt: number;
}

export interface FineImageLink {
  url: string;
  expiresAt: number;
}

interface PublicLink {
  public_url: string;
  expires_at: number;
}

interface DeletedFile {
  id: string;
  deleted: boolean;
}

interface Upload {
  filename: string;
  mime: string;
  ttl: number;
  data: ArrayBuffer;
  progress: (sent: number, total: number) => void;
}

interface Metadata {
  batch_request_id: string;
  state?: string;
}

interface Usage {
  total_tokens?: number;
  cost_in_usd_ticks?: number | string;
}

interface OutputPart {
  type: string;
  text?: string;
  refusal?: string;
}

interface Message {
  type?: string;
  role?: string;
  status?: string;
  phase?: string;
  content?: string | OutputPart[];
  refusal?: string;
}

interface Choice {
  message?: Message;
  finish_reason?: string;
}

interface IncompleteDetails {
  reason?: string;
}

interface Completion {
  incomplete_details?: IncompleteDetails;
  id?: string;
  output?: Message[];
  output_text?: string;
  choices?: Choice[];
  status?: string;
  usage?: Usage;
  error?: Object;
}

interface Envelope extends Completion {
  responses?: Completion;
  chat_get_completion?: Completion;
}

interface InferenceResult {
  response?: Envelope;
  error?: Object;
  usage?: Usage;
}

interface ResultRow extends Metadata {
  batch_result?: InferenceResult;
  error_message?: string;
}

interface ListPage {
  batches?: Batch[];
  batch_request_metadata?: Metadata[];
  results?: ResultRow[];
  pagination_token?: string | null;
}

function validId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(id);
}

function batchPath(batchId: string): string {
  if (!validId(batchId)) throw new Error('Grok 批次编号无效');
  return '/batches/' + batchId;
}

function parse(raw: string): Object {
  try {
    const value = JSON.parse(raw) as Object;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (_) {}
  throw new Error('Grok 返回的数据格式异常，请稍后重试');
}

// Never include server bodies, private prompts, headers or platform exceptions in UI errors.
function failure(status: number): string {
  if (status === 401) return 'Grok API Key 无效或已撤销';
  if (status === 402) return 'Grok API 余额不足，请检查账户额度';
  if (status === 403) return '无法访问 Grok，请检查 API 权限、计费和批处理设置';
  if (status === 404) return '找不到 Grok 模型或批次，请检查访问权限和批次有效期';
  if (status === 409) return 'Grok 请求编号冲突或批次状态已变化，请先核对提交记录';
  if (status === 410) return 'Grok 批次已过期，无法继续读取';
  if (status === 429) return 'Grok 请求受限，请检查接口额度或稍后再试';
  if (status >= 300 && status < 400) return '已拒绝 Grok 接口重定向';
  if (status >= 500) return 'Grok 服务暂不可用，请稍后再试';
  return 'Grok 请求失败（HTTP ' + status + '）';
}

interface GrokErrorCode {
  code?: string;
  error?: GrokErrorCode;
}

function sizeError(value?: Object): boolean {
  if (!value) return false;
  const err = value as GrokErrorCode;
  const code = typeof value === 'string' ? value : err.error?.code ?? err.code;
  return code === 'context_length_exceeded' || code === 'request_too_large' || code === 'input_too_long';
}

function tooLarge(detail: string = ''): Error {
  const error = new Error('Grok 请求过大，无法原样提交，请检查单页大小' + detail);
  error.name = 'FineRequestTooLarge';
  return error;
}

function uncertain(detail: string = ''): Error {
  const error = new Error('尚未确认 Grok 是否收到本批请求，请先核对提交记录，勿重复提交' + detail);
  error.name = 'FineSubmissionUncertain';
  return error;
}

function expiredImage(): Error {
  const error = new Error('Grok 画页文件不存在或已过期，请重新上传该页');
  error.name = 'FineImageExpired';
  return error;
}

// Only the status and result readers may use this signal. No POST is retried.
function lookupFailure(message: string): Error {
  const error = new Error(message);
  error.name = 'FineLookupTransient';
  return error;
}

function diagnostics(start: number, bytes: number, response?: http.HttpResponse): string {
  let code = '';
  if (typeof response?.result === 'string' && response.result.length < 65536) {
    try {
      const info = parse(response.result) as GrokErrorCode;
      const value = info.error?.code ?? info.code;
      if (value && ['internal_error', 'internal_server_error', 'server_error', 'service_unavailable', 'timeout',
        'request_timeout', 'gateway_timeout', 'invalid_request_error', 'invalid_argument', 'rate_limit_exceeded',
        'request_too_large', 'input_too_long', 'context_length_exceeded', 'payload_too_large'].includes(value)) {
        code = ' · ' + value;
      }
    } catch (_) {}
  }
  return code + (bytes > 0 ? ' · ' + bytes + ' 字节' : '') + ' · ' + Math.max(0, Date.now() - start) + ' ms';
}

async function send(key: string, path: string, method: http.RequestMethod, body?: string, upload?: Upload,
  fromFile: boolean = false): Promise<http.HttpResponse> {
  if (!key || key.length > 1024 || !/^[!-~]+$/.test(key) || /^(?:sk-|key-)/i.test(key)) {
    throw new Error('请输入完整的 Grok API Key，请勿使用其他服务的密钥');
  }
  const adding = method === http.RequestMethod.POST && path.endsWith('/requests');
  const lookup = method === http.RequestMethod.GET && /^\/batches\/[A-Za-z0-9_-]+(?:\/results\?.*)?$/.test(path);
  const fileDelete = method === http.RequestMethod.DELETE && path.startsWith('/files/');
  const started = Date.now();
  const bytes = upload ? upload.data.byteLength : body ? buffer.byteLength(body, 'utf8') : 0;
  const uncertainPost = adding || fromFile;
  let request: http.HttpRequest | undefined;
  let response: http.HttpResponse;
  try {
    request = http.createHttp();
    const options: http.HttpRequestOptions = {
      method, header: { 'Authorization': 'Bearer ' + key, 'Content-Type': upload ? 'multipart/form-data' : 'application/json' },
      maxRedirects: 0, usingCache: false, expectDataType: http.HttpDataType.STRING,
      connectTimeout: 15000, readTimeout: upload ? 300000 : adding ? 120000 : 45000, maxLimit: 32 * 1024 * 1024
    };
    if (upload) {
      // Grok requires the expiration field before the file. The native HTTP
      // stack creates the boundary and streams the exact UTF-8 bytes.
      options.multiFormDataList = [
        { name: 'expires_after', contentType: 'text/plain', data: upload.ttl.toString() },
        { name: 'file', contentType: upload.mime, remoteFileName: upload.filename, data: upload.data }
      ];
      let sent = 0;
      request.on('dataSendProgress', (event: http.DataSendProgressInfo) => {
        if (!event || !Number.isSafeInteger(event.sendSize) || !Number.isSafeInteger(event.totalSize) ||
          event.sendSize <= sent || event.totalSize < event.sendSize) return;
        sent = event.sendSize;
        upload.progress(sent, event.totalSize);
      });
    } else if (body !== undefined) options.extraData = body;
    response = await request.request(BASE + path, options);
  } catch (error) {
    const timeout = (error as TransportError)?.code === 2300028 ? '（网络超时 2300028）' : '';
    const detail = timeout + diagnostics(started, bytes);
    if (uncertainPost) throw uncertain(detail);
    if (lookup) throw lookupFailure('无法查询 Grok 批次，请检查网络后重新读取' + detail);
    throw new Error('无法连接 Grok，请检查网络后重试' + detail);
  } finally {
    if (upload) {
      try { request?.off('dataSendProgress'); } catch (_) {}
    }
    try { request?.destroy(); } catch (_) {}
  }
  const status = response.responseCode;
  const detail = Number.isInteger(status) && status >= 100 && status <= 599 ? '（HTTP ' + status + '）' : '';
  if (Number.isInteger(status) && status >= 200 && status < 300) return response;
  if (fileDelete && status === 404) return response;
  if (lookup && (status === 408 || status >= 500)) {
    throw lookupFailure('暂时无法查询 Grok 批次' + detail + diagnostics(started, bytes, response));
  }
  if (uncertainPost && (!Number.isInteger(status) || status < 200 || status === 408 || status === 409 || status >= 500)) {
    throw uncertain(detail + diagnostics(started, bytes, response));
  }
  if (path.endsWith('/public-url') && (status === 404 || status === 410)) throw expiredImage();
  if (path.endsWith('/public-url') && (status === 429 || status === 409)) {
    throw new Error('Grok 暂时无法生成图片链接，请检查团队的有效链接数量（上限 1000 个）或稍后重试' + detail);
  }
  if (adding || upload) {
    if (status === 413) throw tooLarge(detail);
    if (status === 400 && typeof response.result === 'string') {
      let reason: Object | undefined;
      try { reason = parse(response.result); } catch (_) {}
      if (sizeError(reason)) throw tooLarge(detail);
    }
  }
  if (!detail) throw new Error('Grok 响应状态异常，请稍后重试');
  const message = failure(status);
  const report = adding || upload || fromFile || path.startsWith('/files/') || status >= 500;
  throw new Error(message + (report && !message.includes('HTTP') ? detail : '') +
    (report ? diagnostics(started, bytes, response) : ''));
}

async function call(key: string, path: string, method: http.RequestMethod, body?: string): Promise<string> {
  const response = await send(key, path, method, body);
  return typeof response.result === 'string' ? response.result : '';
}

// The language-models endpoint reports access and modalities but not Batch
// support. Only expose families documented for Batch, image input and schema
// output at https://docs.grok.com/developers/models (including their aliases).
// First entry is the canonical name. Keep aliases for accounts exposing
// only a snapshot ID plus the API names in the aliases field.
const BATCH_MODELS: string[][] = [
  ['grok-4.7', 'grok-4.7-latest'],
  ['grok-4.6', 'grok-4.6-latest'],
  ['grok-4.5', 'grok-4.5-latest', 'grok-build-latest'],
  ['grok-4.3', 'grok-4.3-latest'],
  ['grok-4.20-0309-reasoning', 'grok-4.20-reasoning-latest', 'grok-4.20', 'grok-4.20-reasoning',
    'grok-4.20-0309', 'grok-4.20-beta-0309-reasoning', 'grok-4.20-beta', 'grok-4.20-beta-0309',
    'grok-4.20-beta-latest', 'grok-4.20-beta-latest-reasoning', 'grok-4.20-beta-reasoning',
    'grok-4.20-experimental-beta-0304-reasoning', 'grok-4.20-experimental-beta-0304',
    'grok-4.20-experimental-beta-reasoning-latest', 'grok-4.20-experimental-beta-latest', 'grok-4.20-reasoning-gv2'],
  ['grok-4.20-0309-non-reasoning', 'grok-4.20-non-reasoning', 'grok-4.20-non-reasoning-latest',
    'grok-4.20-beta-non-reasoning', 'grok-4.20-beta-latest-non-reasoning', 'grok-4.20-experimental-beta-0304-non-reasoning',
    'grok-4.20-experimental-beta-non-reasoning-latest', 'grok-4.20-beta-0309-non-reasoning', 'grok-4.20-non-reasoning-gv2'],
  ['grok-4.20-multi-agent-0309', 'grok-4.20-multi-agent', 'grok-4.20-multi-agent-latest',
    'grok-4.20-multi-agent-beta-latest', 'grok-4.20-multi-agent-experimental-beta-0304',
    'grok-4.20-multi-agent-experimental-beta-latest', 'grok-4.20-multi-agent-beta-0309']
];

function batchFamily(id: string): string {
  for (const names of BATCH_MODELS) {
    if (names.includes(id)) return names[0];
  }
  return '';
}

export function validFineModel(id: string): boolean {
  return batchFamily(id).length > 0;
}

// Providers can return a snapshot ID (even "latest") plus usable aliases.
// Prefer an explicitly available canonical name and avoid duplicate entries.
function modelName(row: ModelInfo): string {
  if (!row || !row.id || typeof row.id !== 'string') return '';
  let id = validFineModel(row.id) ? row.id : '';
  if (Array.isArray(row.aliases)) {
    for (const alias of row.aliases) {
      const family = batchFamily(alias);
      if (!family || (id && family !== batchFamily(id))) continue;
      if (!id || alias === family) id = alias;
    }
  }
  return id;
}

function supportsTranslation(row: ModelInfo): boolean {
  const input = row.input_modalities;
  const output = row.output_modalities;
  return Array.isArray(input) && Array.isArray(output) && input.includes('image') &&
    input.includes('text') && output.includes('text');
}

function outputPrice(row?: ModelInfo): number {
  // https://docs.grok.com/developers/rest-api-reference/inference/models
  // Prices are cents per 100 million tokens. The long-context tier,
  // Batch discount and the eventual usage charge are separate quantities.
  const price = row?.completion_text_token_price;
  return typeof price === 'number' && Number.isSafeInteger(price) && price >= 0 ? price / 10000 : -1;
}

function modelWindow(row?: ModelInfo): number {
  const size = row?.context_length;
  return typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : 0;
}

export async function fineModels(key: string): Promise<FineModel[]> {
  const list = parse(await call(key, '/language-models', http.RequestMethod.GET)) as ModelList;
  if (!Array.isArray(list.models)) throw new Error('Grok 未返回有效的语言模型列表');
  const allowed = new Map<string, ModelInfo>();
  for (const row of list.models) {
    const id = modelName(row);
    if (!id || id.includes(key) || !supportsTranslation(row)) continue;
    const family = batchFamily(id);
    if (!allowed.has(family) || id === family) allowed.set(family, row);
  }
  const details = new Map<string, ModelInfo>();
  // context_length is documented on /models, not /language-models.
  // Never infer a window from long_context_threshold (a price boundary).
  if (Array.from(allowed.values()).some((row: ModelInfo) => !modelWindow(row) || outputPrice(row) < 0)) {
    try {
      const data = (parse(await call(key, '/models', http.RequestMethod.GET)) as ModelList).data;
      if (Array.isArray(data)) {
        for (const row of data) {
          const family = batchFamily(modelName(row));
          if (allowed.has(family)) details.set(family, row);
        }
      }
    } catch (_) {
      // Access and modalities are already verified. The optional catalogue
      // cannot grant access, and a missing price must not be shown as zero.
    }
  }
  const result: FineModel[] = [];
  for (const names of BATCH_MODELS) {
    const family = names[0];
    const row = allowed.get(family);
    if (!row) continue;
    const extra = details.get(family);
    const published = family === 'grok-4.3' || family.startsWith('grok-4.20-') ? 1000000 : 500000;
    const context = modelWindow(row) || modelWindow(extra) || published;
    const price = outputPrice(row);
    result.push({ id: modelName(row), price: price >= 0 ? price : outputPrice(extra), context });
  }
  return result;
}

export async function fineCheck(key: string, model: string = 'grok-4.7'): Promise<string> {
  if (!validFineModel(model) || model.includes(key)) throw new Error('精翻模型无效');
  const row = parse(await call(key, '/models/' + model, http.RequestMethod.GET)) as ModelInfo;
  // Keep the submission pinned to the checked ID even when the endpoint
  // returns the generic "latest" ID or a versioned snapshot.
  const resolved = modelName(row);
  if ((row.id !== 'latest' || resolved !== '') && batchFamily(resolved) !== batchFamily(model)) {
    throw new Error('当前 Grok 密钥未获 ' + model + ' 访问权限');
  }
  return model;
}

// This call creates only an empty batch. Save its ID before adding any billable requests.
export async function batchCreate(key: string, name: string): Promise<string> {
  if (!name.trim()) throw new Error('精翻批次名称不能为空');
  const body = JSON.stringify({ name });
  const batch = parse(await call(key, '/batches', http.RequestMethod.POST, body)) as Batch;
  if (!validId(batch.batch_id) || (batch.name !== undefined && batch.name !== name)) {
    throw new Error('Grok 未返回匹配的批次编号');
  }
  return batch.batch_id;
}

export async function batchAdd(key: string, batchId: string, requestId: string, responses: string): Promise<void> {
  const path = batchPath(batchId) + '/requests';
  if (!validId(requestId)) throw new Error('精翻请求编号无效');
  // Validate the serialized object, then reuse it verbatim instead of re-encoding all the image strings.
  if (responses.length > MAX_REQUEST_BYTES) throw tooLarge();
  const source = parse(responses) as Record<string, Object>;
  if (!validFineModel(source['model'] as string)) throw new Error('精翻模型无效');
  const body = '{"batch_requests":[{"batch_request_id":' + JSON.stringify(requestId) +
    ',"batch_request":{"responses":' + responses + '}}]}';
  if (buffer.byteLength(body, 'utf8') > MAX_REQUEST_BYTES) throw tooLarge();
  // The API has no required success response body. A lost acknowledgement must be reconciled by ID.
  await call(key, path, http.RequestMethod.POST, body);
}

function nextPage(page: ListPage, seen: Set<string>): string {
  const token = page.pagination_token;
  if (token === undefined || token === null || token === '') return '';
  if (typeof token !== 'string' || token.length > 8192 || seen.has(token) || seen.size >= 10000) {
    throw new Error('Grok 批次分页异常，请稍后重试');
  }
  seen.add(token);
  return '&pagination_token=' + encodeURIComponent(token);
}

function checkFileId(key: string, id: string): void {
  if (!validId(id) || !/^file[_-][a-zA-Z0-9]/.test(id) || id.includes(key)) {
    throw new Error('Grok 文件编号无效');
  }
}

// https://docs.grok.com/developers/rest-api-reference/files/upload
// A file is input only. Never submit a batch unless its upload is complete,
// scoped to this request and explicitly marked for automatic deletion.
export async function uploadBatchFile(key: string, requestId: string, responses: string,
  progress: (sent: number, total: number) => void): Promise<string> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId) || requestId.includes(key)) {
    throw new Error('精翻请求编号无效');
  }
  if (responses.length > MAX_REQUEST_BYTES) throw tooLarge();
  // Require a single compact line. Raw CR or LF could insert a second request.
  if (/[\r\n]/.test(responses)) throw new Error('精翻请求包含多行');
  const source = parse(responses) as Record<string, Object>;
  if (!validFineModel(source['model'] as string) || !Array.isArray(source['input']) || !source['input'].length || source['store'] !== false) {
    throw new Error('精翻请求体格式无效');
  }
  const line = '{"custom_id":' + JSON.stringify(requestId) + ',"method":"POST","url":"/v1/responses","body":' +
    responses + '}\n';
  const bytes = buffer.from(line, 'utf8');
  if (bytes.length > MAX_REQUEST_BYTES) throw tooLarge();
  const data = bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.length ? bytes.buffer :
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  const filename = requestId + '.jsonl';
  const receipt = await uploadFile(key, { filename, data, progress, mime: 'application/jsonl', ttl: FILE_TTL });
  return receipt.id;
}

async function uploadFile(key: string, upload: Upload): Promise<FileReceipt> {
  const bytes = upload.data.byteLength;
  const response = await send(key, '/files', http.RequestMethod.POST, undefined, upload);
  const file = parse(typeof response.result === 'string' ? response.result : '') as FileReceipt;
  checkFileId(key, file.id);
  // Do not delete an unrecognized file. The filename is a fresh random UUID.
  if (file.filename !== upload.filename) throw new Error('Grok 返回的文件名与本次上传不符，未使用该文件');
  if (file.bytes !== bytes || !Number.isSafeInteger(file.created_at) || !Number.isSafeInteger(file.expires_at) ||
    file.created_at <= 0 || file.expires_at <= file.created_at || file.expires_at - file.created_at > upload.ttl) {
    try { await deleteBatchFile(key, file.id); } catch (_) {
      throw new Error('Grok 文件大小或有效期异常。自动清理失败，请在 Grok 控制台核对文件');
    }
    throw new Error('Grok 文件大小或有效期异常，已清理文件');
  }
  return file;
}

// Keep page uploads private until their IDs have been saved by the job.
// The download manager supplies the MIME type from the actual image header.
export async function uploadFineImage(key: string, name: string, mime: string, data: ArrayBuffer,
  progress: (sent: number, total: number) => void): Promise<FineImageUpload> {
  const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '';
  if (!ext || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpg|png|webp)$/i.test(name) ||
    !name.endsWith(ext) || name.includes(key)) throw new Error('Grok 图片上传参数无效');
  if (!(data.byteLength > 0 && data.byteLength <= 25 * 1024 * 1024)) {
    throw new Error('画页为空或超过 Grok 每张图片 25 MiB 的限制');
  }
  const file = await uploadFile(key, { filename: name, data, progress, mime, ttl: IMAGE_TTL });
  return { id: file.id, expiresAt: file.expires_at * 1000 };
}

// The opaque token is a bearer credential. Pass the URL only to Grok's
// image input, never to our authenticated HTTP client, logs or job receipts.
export function validFineImageUrl(url: string, id?: string): boolean {
  if (typeof url !== 'string' || url.length > 2048) return false;
  const match = /^https:\/\/files-cdn\.(?:x\.ai|grok\.com)\/[A-Za-z0-9_-]+\/(file[_-][A-Za-z0-9][A-Za-z0-9_-]{0,250})\.(?:jpg|jpeg|png|webp)$/.exec(url);
  return !!match && (id === undefined || match[1] === id);
}

export async function publishFineImage(key: string, id: string): Promise<FineImageLink> {
  checkFileId(key, id);
  // {} inherits the private file's expiration, including on resumed uploads.
  // Sending a fresh 48-hour TTL here would exceed the remaining lifetime.
  const path = '/files/' + id + '/public-url';
  const raw = await call(key, path, http.RequestMethod.POST, '{}');
  try {
    const link = parse(raw) as PublicLink;
    const deadline = link.expires_at * 1000;
    if (!Number.isSafeInteger(link.expires_at) || link.expires_at <= 0 ||
      deadline > Date.now() + IMAGE_TTL * 1000 || !validFineImageUrl(link.public_url, id) ||
      link.public_url.includes(key)) throw new Error();
    if (deadline <= Date.now()) throw expiredImage();
    return { url: link.public_url, expiresAt: deadline };
  } catch (error) {
    if ((error as Error).name === 'FineImageExpired') throw error as Error;
    try { await call(key, path + '/revoke', http.RequestMethod.POST); } catch (_) {
      throw new Error('Grok 图片链接回执异常且无法确认撤销，请在 Grok 控制台核对文件');
    }
    throw new Error('Grok 图片链接或有效期异常，未使用该链接');
  }
}

export async function removeFineImage(key: string, id: string): Promise<void> {
  checkFileId(key, id);
  const path = '/files/' + id;
  try {
    // Deleting a file also revokes its URL. 404 means it already expired.
    const response = await send(key, path, http.RequestMethod.DELETE);
    if (response.responseCode === 404 || response.responseCode === 204) return;
    const receipt = parse(typeof response.result === 'string' ? response.result : '') as DeletedFile;
    if (receipt.deleted !== true || receipt.id !== id) throw new Error('未确认 Grok 已删除图片');
  } catch (error) {
    // Disable public access independently even when deletion failed. Keep
    // the file ID on the job so cleanup can be attempted again later.
    try { await call(key, path + '/public-url/revoke', http.RequestMethod.POST); } catch (_) {}
    throw error as Error;
  }
}

function matchesFile(batch: Batch, name: string, fileId: string, key: string): boolean {
  return batch.name === name && validId(batch.batch_id) && !batch.batch_id.includes(key) &&
    (batch.input_file_id === undefined || batch.input_file_id === fileId);
}

export async function createFileBatch(key: string, name: string, fileId: string): Promise<string> {
  checkFileId(key, fileId);
  if (!validId(name) || name.includes(key)) throw new Error('精翻批次名称无效');
  const body = JSON.stringify({ name, input_file_id: fileId });
  const started = Date.now();
  const response = await send(key, '/batches', http.RequestMethod.POST, body, undefined, true);
  try {
    const batch = parse(typeof response.result === 'string' ? response.result : '') as Batch;
    if (matchesFile(batch, name, fileId, key)) return batch.batch_id;
  } catch (_) {}
  throw uncertain('（HTTP ' + response.responseCode + '，回执异常）' +
    diagnostics(started, buffer.byteLength(body, 'utf8')));
}

// A lost POST acknowledgement must only be reconciled with a GET. Names are
// random per attempt and preserved on disk before sending the creation request.
export async function findFileBatch(key: string, name: string, fileId: string): Promise<string> {
  checkFileId(key, fileId);
  if (!validId(name) || name.includes(key)) throw new Error('精翻批次名称无效');
  const seen = new Set<string>();
  let found = '';
  let query = '';
  do {
    const page = parse(await call(key, '/batches?limit=100' + query, http.RequestMethod.GET)) as ListPage;
    if (!Array.isArray(page.batches)) throw new Error('无法核对 Grok 批次列表');
    for (const row of page.batches) {
      if (!row || typeof row.name !== 'string' || !validId(row.batch_id)) throw new Error('Grok 批次记录无效');
      if (row.name !== name) continue;
      if (!matchesFile(row, name, fileId, key) || (found && found !== row.batch_id)) {
        throw new Error('Grok 批次名重复或输入文件不符，请核对云端记录');
      }
      found = row.batch_id;
    }
    query = nextPage(page, seen);
  } while (query);
  return found;
}

export async function deleteBatchFile(key: string, fileId: string): Promise<void> {
  checkFileId(key, fileId);
  await send(key, '/files/' + fileId, http.RequestMethod.DELETE);
}

export async function batchContains(key: string, batchId: string, requestId: string): Promise<boolean> {
  const path = batchPath(batchId) + '/requests?limit=1000';
  if (!validId(requestId)) throw new Error('精翻请求编号无效');
  const seen = new Set<string>();
  let query = '';
  do {
    const page = parse(await call(key, path + query, http.RequestMethod.GET)) as ListPage;
    const rows = page.batch_request_metadata;
    if (!Array.isArray(rows)) throw new Error('无法核对 Grok 请求列表');
    for (const row of rows) {
      if (!row || typeof row.batch_request_id !== 'string') throw new Error('Grok 请求记录缺少编号');
      if (row.batch_request_id === requestId) return true;
    }
    query = nextPage(page, seen);
  } while (query);
  return false;
}

function expiration(value?: string | number): number {
  if (!value) return 0;
  if (typeof value === 'string' && !/^\d+$/.test(value)) {
    const date = Date.parse(value);
    return Number.isFinite(date) && date > 0 ? date : 0;
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) return 0;
  return n < 100000000000 ? n * 1000 : n;
}

export async function batchStatus(key: string, batchId: string): Promise<BatchStatus> {
  const batch = parse(await call(key, batchPath(batchId), http.RequestMethod.GET)) as Batch;
  if (batch.batch_id !== batchId || !batch.state) throw new Error('Grok 批次状态与本地记录不匹配');
  const total = batch.state.num_requests;
  const pending = batch.state.num_pending;
  const cancelled = batch.state.num_cancelled ?? 0;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(pending) || !Number.isSafeInteger(cancelled) ||
    total < 0 || pending < 0 || cancelled < 0 || pending + cancelled > total) throw new Error('Grok 批次进度异常');
  const status: BatchStatus = { total, pending, cancelled, expiresAt: expiration(batch.expire_time ?? batch.expires_at) };
  const success = batch.state.num_success;
  const errors = batch.state.num_error;
  if ((success !== undefined && (!Number.isSafeInteger(success) || success < 0)) ||
    (errors !== undefined && (!Number.isSafeInteger(errors) || errors < 0)) ||
    (success ?? 0) + (errors ?? 0) + cancelled + pending > total) throw new Error('Grok 批次进度异常');
  if (success !== undefined) status.success = success;
  if (errors !== undefined) status.errors = errors;
  if (typeof batch.cancel_time === 'string' && expiration(batch.cancel_time) > 0) {
    status.stopped = true;
    // The Batch API sets cancel_by_xai_message when it cancels file ingestion.
    // The content can include excerpts from the input and must stay private.
    if (typeof batch.cancel_by_xai_message === 'string' && batch.cancel_by_xai_message.trim()) status.failedFile = true;
  }
  return status;
}

function dollars(usage?: Usage): number {
  const value = usage?.cost_in_usd_ticks;
  if (value === undefined || (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value)))) return -1;
  const ticks = Number(value);
  return Number.isSafeInteger(ticks) && ticks >= 0 ? ticks / 10000000000 : -1;
}

function waiting(status?: string): boolean {
  return status === 'pending' || status === 'queued' || status === 'in_progress' || status === 'running';
}

// Read only the public assistant reply. Do not copy prompts, reasoning or tool arguments.
function readMessage(message: Message, answer: BatchAnswer): void {
  if ((message.role && message.role !== 'assistant') || (message.type && message.type !== 'message') ||
    (message.phase && message.phase !== 'final_answer')) return;
  if (typeof message.refusal === 'string' && message.refusal) {
    answer.refusal = true;
    answer.text = message.refusal;
    return;
  }
  if (typeof message.content === 'string') {
    answer.text = message.content;
    return;
  }
  if (!Array.isArray(message.content)) return;
  const text: string[] = [];
  const refusal: string[] = [];
  for (const part of message.content) {
    if (!part) continue;
    if (part.type === 'output_text' && typeof part.text === 'string') text.push(part.text);
    if (part.type === 'refusal') {
      answer.refusal = true;
      if (typeof part.refusal === 'string') refusal.push(part.refusal);
      else if (typeof part.text === 'string') refusal.push(part.text);
    }
  }
  answer.text = answer.refusal ? refusal.join('') : text.join('');
}

function readAnswer(row: ResultRow, key: string): BatchAnswer | undefined {
  if (waiting(row.state)) return undefined;
  const result = row.batch_result;
  const envelope = result?.response;
  // Batch may expose a Responses result or normalize it to a chat completion.
  const reply = envelope?.responses ?? envelope?.chat_get_completion ?? envelope;
  if (waiting(reply?.status)) return undefined;
  const usage = reply?.usage ?? envelope?.usage ?? result?.usage;
  const count = usage?.total_tokens ?? 0;
  const answer: BatchAnswer = { requestId: row.batch_request_id, text: '', refusal: false, error: '',
    tokens: Number.isSafeInteger(count) && count >= 0 ? count : 0, usd: dollars(usage) };
  if (result?.error || row.error_message || reply?.error || row.state === 'failed' || reply?.status === 'failed') {
    answer.error = 'Grok 批处理请求执行失败';
    if (sizeError(result?.error) || sizeError(reply?.error)) {
      answer.tooLarge = true;
      answer.error = 'Grok 请求超出容量，重试时将缩小分组';
    }
  } else if (row.state === 'cancelled' || reply?.status === 'cancelled') {
    answer.error = 'Grok 批处理请求已取消';
  } else if (reply?.status === 'incomplete') {
    if (reply.incomplete_details?.reason === 'max_output_tokens') answer.tooLarge = true;
    answer.error = 'Grok 输出不完整，请检查内容长度或模型限制';
  }
  if (reply && Array.isArray(reply.output)) {
    for (let i = reply.output.length - 1; i >= 0; i--) {
      const message = reply.output[i];
      if (!message || message.type !== 'message' || message.role !== 'assistant') continue;
      if (waiting(message.status)) return undefined;
      if (message.status === 'incomplete') answer.error = 'Grok 输出不完整';
      readMessage(message, answer);
      if (answer.text || answer.refusal) break;
    }
  } else if (reply && Array.isArray(reply.choices) && reply.choices.length > 0) {
    const choice = reply.choices[0];
    if (choice?.message) readMessage(choice.message, answer);
    if (choice?.finish_reason === 'length') {
      answer.tooLarge = true;
      answer.error = 'Grok 输出达到长度限制';
    }
    if (choice?.finish_reason === 'content_filter') answer.refusal = true;
  } else if (typeof reply?.output_text === 'string') {
    answer.text = reply.output_text;
  } else if (!answer.error) {
    throw new Error('Grok 批处理返回了无法识别的结果，请稍后重新读取');
  }
  answer.text = answer.text.split(key).join('【已脱敏】');
  return answer;
}

export async function batchResults(key: string, batchId: string, wanted: string[]): Promise<BatchAnswer[]> {
  const path = batchPath(batchId) + '/results?limit=10';
  const ids = new Set<string>(wanted);
  if (ids.size !== wanted.length || wanted.some((id: string) => !validId(id))) throw new Error('精翻请求编号无效或重复');
  if (!ids.size) return [];
  const found = new Set<string>();
  const seen = new Set<string>();
  const answers: BatchAnswer[] = [];
  let query = '';
  do {
    const page = parse(await call(key, path + query, http.RequestMethod.GET)) as ListPage;
    if (!Array.isArray(page.results)) throw new Error('Grok 批次缺少结果列表');
    for (const row of page.results) {
      if (!row || !ids.has(row.batch_request_id)) continue;
      const answer = readAnswer(row, key);
      if (!answer) continue;
      if (found.has(answer.requestId)) throw new Error('Grok 返回了重复的请求结果');
      found.add(answer.requestId);
      answers.push(answer);
    }
    query = nextPage(page, seen);
  } while (query && found.size < ids.size);
  return answers;
}

export async function batchCancel(key: string, batchId: string): Promise<void> {
  const raw = await call(key, batchPath(batchId) + ':cancel', http.RequestMethod.POST);
  if ((parse(raw) as Batch).batch_id !== batchId) throw new Error('尚未确认 Grok 批次已取消');
}
