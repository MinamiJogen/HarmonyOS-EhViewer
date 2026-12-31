import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL(
  '../entry/src/main/ets/reader/translation/FineBatchApi.ets', import.meta.url), 'utf8');
const script = new vm.Script(stripTypeScriptTypes(source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
  '\n;({fineModels,validFineModel,batchCreate,batchAdd,batchContains,batchStatus,batchResults,batchCancel,' +
  'uploadBatchFile,createFileBatch,findFileBatch,deleteBatchFile,uploadFineImage,publishFineImage,removeFineImage,validFineImageUrl})'));
const root = 'https://api.grok.com/v1';
const key = 'xai-test-not-a-key';
const batchId = 'batch_1934e8b5-f3dc-45f1-8329-9841b0aee9d8';
const base = root + '/batches/' + batchId;
const requestId = 'request_01';
const model = 'grok-4.7';
const name = 'EhViewer-123';
const input = { model, input: [{ role: 'user', content: [{ type: 'input_text', text: '示例' }] }], store: false };
const raw = JSON.stringify(input);
const response = (data, code = 200) => ({ responseCode: code, result: JSON.stringify(data) });
const metadata = (ids, pagination_token) => response({
  batch_request_metadata: ids.map(batch_request_id => ({ batch_request_id, state: 'pending' })), pagination_token
});
const results = (rows, pagination_token) => response({ results: rows, pagination_token });
const row = (body, id = requestId) => ({ batch_request_id: id, batch_result: { response: body } });
const chat = (text, extra = {}) => ({ chat_get_completion: {
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], ...extra
} });
const message = (...content) => ({ type: 'message', role: 'assistant', status: 'completed', content });
const part = text => ({ type: 'output_text', text });
const completion = (...output) => ({ status: 'completed', output });
const read = async (api, ids = [requestId]) => structuredClone(await api.batchResults(key, batchId, ids));
const safe = error => !error.message.includes(key) && !error.message.includes('private');

function fixture(t, ...queue) {
  const calls = [];
  const http = {
    HttpDataType: { STRING: 'string' },
    RequestMethod: { GET: 'GET', POST: 'POST', DELETE: 'DELETE' },
    createHttp() {
      const call = { closed: false };
      calls.push(call);
      return {
        on(type, handler) {
          call.listening = type;
          call.handler = handler;
        },
        off(type) {
          call.stopped = type;
          call.handler = undefined;
        },
        async request(url, options) {
          Object.assign(call, { url, ...options });
          if (call.handler) {
            for (const sendSize of [0, 120, 80, 200, 200, 201]) call.handler({ sendSize, totalSize: 200 });
          }
          const next = queue.shift();
          if (!next) call.unexpected = true;
          if (!next || next instanceof Error) throw next ?? new Error('Unexpected request');
          return next;
        },
        destroy() { call.closed = true; }
      };
    }
  };
  t.after(() => {
    assert.equal(queue.length, 0, 'unconsumed mock response');
    for (const call of calls) {
      assert.ok(!call.unexpected, 'unexpected HTTP request ' + call.url);
      assert.ok(call.url.startsWith(root + '/'));
      assert.equal(call.closed, true);
      if (call.listening) assert.equal(call.stopped, 'dataSendProgress');
      assert.equal(call.header.Authorization, 'Bearer ' + key);
      assert.equal(call.header.Cookie, undefined);
      assert.equal(call.maxRedirects, 0);
      assert.equal(call.usingCache, false);
      assert.equal((call.url + call.extraData).includes(key), false);
      if (call.method === 'GET') assert.equal(call.extraData, undefined);
    }
  });
  return { calls, ...script.runInNewContext({ http, buffer: Buffer }) };
}

const vision = (id, extra = {}) => ({
  id, input_modalities: ['text', 'image'], output_modalities: ['text'],
  completion_text_token_price: 60000, completion_text_token_price_long_context: 120000,
  long_context_threshold: 200000, ...extra
});

test('model discovery resolves eligible aliases, never infers access from latest alone and masks a rejected key', async t => {
  const f = fixture(t, response({ models: [vision('latest'), vision('snapshot', { aliases: [model], context_length: 500000 })] }),
    response({ models: [vision('latest')] }), response({ message: key }, 401));
  assert.deepEqual(structuredClone(await f.fineModels(key)), [{ id: model, price: 6, context: 500000 }]);
  assert.deepEqual(structuredClone(await f.fineModels(key)), []);
  await assert.rejects(f.fineModels(key), e => safe(e) && e.message.includes('API Key'));
  assert.ok(f.calls.every(c => c.url === root + '/language-models' && c.method === 'GET'));
});

test('key discovery reads only Grok metadata, distinguishing standard output prices from long-context rates and windows', async t => {
  const f = fixture(t, response({ models: [
    vision('grok-4.3', { completion_text_token_price: 25000 }),
    vision('grok-4.7'), vision('grok-4.5', { completion_text_token_price: null })
  ] }), response({ data: [
    { id: 'grok-4.5', completion_text_token_price: 55000, context_length: 640000 },
    { id: 'grok-4.3-latest', context_length: 1000000 },
    { id: 'latest', aliases: ['grok-4.7-latest'], context_length: 480000 },
    { id: 'grok-4.6', completion_text_token_price: 12345, context_length: 1000000 }
  ] }));
  assert.deepEqual(structuredClone(await f.fineModels(key)), [
    { id: 'grok-4.7', price: 6, context: 480000 },
    { id: 'grok-4.5', price: 5.5, context: 640000 },
    { id: 'grok-4.3', price: 2.5, context: 1000000 }
  ]);
  assert.deepEqual(f.calls.map(c => [c.method, c.url]), [['GET', root + '/language-models'], ['GET', root + '/models']]);
});

test('model selection excludes non-vision, non-text, unsupported and malformed rows and deduplicates aliases', async t => {
  const f = fixture(t, response({ models: [
    null, {}, vision('grok-4.7', { input_modalities: ['text'] }),
    vision('grok-4.6', { output_modalities: ['image'] }),
    vision('grok-4.5', { input_modalities: ['image'] }),
    vision('grok-4.20', { input_modalities: 'text,image' }),
    vision('grok-imagine-image'), vision('grok-4.3?private=1'), vision('not-supported'),
    vision('latest', { aliases: ['grok-4.3-latest'], context_length: 1000000 }),
    vision('grok-4.3', { aliases: ['grok-4.3-latest'], context_length: 1000000 }),
    vision('grok-4.3-latest', { context_length: 1000000 }),
    vision('snapshot', { aliases: [null, 'grok-4.20-non-reasoning'], context_length: 750000 })
  ] }));
  assert.deepEqual(structuredClone(await f.fineModels(key)), [
    { id: 'grok-4.3', price: 6, context: 1000000 },
    { id: 'grok-4.20-non-reasoning', price: 6, context: 750000 }
  ]);
  assert.equal(f.calls.length, 1);
});

test('optional catalogue failure retains verified models and unknown price is distinct from free', async t => {
  const f = fixture(t, response({ models: [
    vision('grok-4.7', { completion_text_token_price: 0 }),
    vision('grok-4.6', { completion_text_token_price: -1 }),
    vision('grok-4.5', { completion_text_token_price: 'private ' + key }),
    vision('grok-4.20-multi-agent-0309', { completion_text_token_price: null }),
    vision('grok-4.20-0309-reasoning', { completion_text_token_price: 25000 })
  ] }), response({ error: 'private ' + key }, 503));
  assert.deepEqual(structuredClone(await f.fineModels(key)), [
    { id: 'grok-4.7', price: 0, context: 500000 },
    { id: 'grok-4.6', price: -1, context: 500000 },
    { id: 'grok-4.5', price: -1, context: 500000 },
    { id: 'grok-4.20-0309-reasoning', price: 2.5, context: 1000000 },
    { id: 'grok-4.20-multi-agent-0309', price: -1, context: 1000000 }
  ]);
});

test('an empty or rejected key response never enables a default model, leaks a secret or sends an inference request', async t => {
  const empty = fixture(t, response({ models: [] }));
  assert.deepEqual(structuredClone(await empty.fineModels(key)), []);
  for (const bad of [response({ data: [vision('grok-4.7')] }), response({ models: 'private' }),
    response({ message: 'private ' + key }, 401), response({}, 307), new Error(key)]) {
    const f = fixture(t, bad);
    await assert.rejects(f.fineModels(key), safe);
    assert.deepEqual(f.calls.map(c => [c.method, c.url]), [['GET', root + '/language-models']]);
  }
});

test('submissions keep the discovered alias and reject malformed model names before HTTP', async t => {
  const id = 'grok-4.6-latest';
  const f = fixture(t, response({ models: [vision('latest', { aliases: [id], context_length: 500000 })] }),
    { responseCode: 204, result: '' });
  const [selected] = await f.fineModels(key);
  assert.equal(selected.id, id);
  await f.batchAdd(key, batchId, requestId, JSON.stringify({ ...input, model: selected.id }));
  assert.equal(JSON.parse(f.calls[1].extraData).batch_requests[0].batch_request.responses.model, id);
  for (const rejected of ['latest', 'grok-4.7?token=' + key, '../files', 'grok-4.5\n', 'grok-imagine-image', key]) {
    assert.equal(f.validFineModel(rejected), false);
    await assert.rejects(f.batchAdd(key, batchId, requestId, JSON.stringify({ ...input, model: rejected })), safe);
  }
  assert.equal(f.calls.length, 2);
});

test('an empty batch receipt precedes the only inference POST and its Responses object is not double-encoded', async t => {
  const f = fixture(t, response({ batch_id: batchId, name }, 201), { responseCode: 204, result: '' });
  assert.equal(await f.batchCreate(key, name), batchId);
  await f.batchAdd(key, batchId, requestId, raw);
  assert.deepEqual(f.calls.map(c => [c.method, c.url]), [
    ['POST', root + '/batches'], ['POST', base + '/requests']
  ]);
  assert.deepEqual(JSON.parse(f.calls[0].extraData), { name });
  assert.deepEqual(JSON.parse(f.calls[1].extraData), {
    batch_requests: [{ batch_request_id: requestId, batch_request: { responses: input } }]
  });
});

test('a bad batch creation receipt cannot be used to send any content', async t => {
  for (const bad of [{}, { batch_id: '../other' }, { batch_id: batchId, name: 'other' }]) {
    const f = fixture(t, response(bad));
    await assert.rejects(f.batchCreate(key, name), safe);
    assert.equal(f.calls.length, 1);
  }
});

test('old provider secrets, malformed IDs and malformed bodies are rejected before HTTP', async t => {
  const f = fixture(t);
  for (const bad of ['', 'sk-wrong', 'key-wrong', 'a b', key + '\r\nX-Auth: bad']) {
    await assert.rejects(f.fineModels(bad));
  }
  for (const bad of ['', '../other', 'id?query=true', 'https://example.org', batchId + ':cancel']) {
    await assert.rejects(f.batchStatus(key, bad));
    await assert.rejects(f.batchContains(key, bad, requestId));
    await assert.rejects(f.batchAdd(key, batchId, bad, raw));
    await assert.rejects(f.batchCancel(key, bad));
    await assert.rejects(read(f, [bad]));
  }
  for (const bad of ['not JSON', '[]', 'null', '{},"extra":{}']) {
    await assert.rejects(f.batchAdd(key, batchId, requestId, bad), e => e.name !== 'FineSubmissionUncertain');
  }
  await assert.rejects(read(f, [requestId, requestId]));
  assert.deepEqual(await read(f, []), []);
  assert.equal(f.calls.length, 0);
});

test('lost or conflicting acknowledgement triggers reconciliation by request ID without another POST', async t => {
  for (const lost of [new Error('private ' + key), ...[408, 409, 500, 503].map(code => response({ key }, code))]) {
    const cursor = 'opaque+/=&next=private';
    const f = fixture(t, lost, metadata(['another'], cursor), metadata([requestId], null));
    await assert.rejects(f.batchAdd(key, batchId, requestId, raw), e => e.name === 'FineSubmissionUncertain' && safe(e));
    assert.equal(await f.batchContains(key, batchId, requestId), true);
    assert.deepEqual(f.calls.map(c => c.method), ['POST', 'GET', 'GET']);
    const url = new URL(f.calls[2].url);
    assert.equal(url.origin + url.pathname, base + '/requests');
    assert.equal(url.searchParams.get('pagination_token'), cursor);
    assert.equal(url.searchParams.has('next'), false);
  }
});

test('ordinary rejections never include the echoed input or masquerade as lost acknowledgements', async t => {
  for (const status of [307, 400, 401, 402, 403, 404, 410, 413, 429]) {
    const f = fixture(t, response({ error: { message: 'private ' + key } }, status));
    await assert.rejects(f.batchAdd(key, batchId, requestId, raw), e => e.name !== 'FineSubmissionUncertain' && safe(e));
    assert.equal(f.calls.length, 1);
  }
});

test('a negative request lookup requires complete, well-formed metadata pages', async t => {
  const f = fixture(t, metadata([], 'a'), metadata(['other'], ''));
  assert.equal(await f.batchContains(key, batchId, requestId), false);
  assert.equal(f.calls.length, 2);
  for (const pages of [[metadata([], 'loop'), metadata([], 'loop')], [response({})],
    [response({ batch_request_metadata: [{}] })], [new Error(key)]]) {
    const bad = fixture(t, ...pages);
    await assert.rejects(bad.batchContains(key, batchId, requestId), safe);
  }
});

test('progress distinguishes an empty batch and reports expiration in milliseconds', async t => {
  const state = { num_requests: 6, num_pending: 2, num_success: 1, num_error: 1, num_cancelled: 2 };
  const iso = '2026-12-31T00:00:00Z';
  const f = fixture(t, response({ batch_id: batchId, state: { num_requests: 0, num_pending: 0 } }),
    response({ batch_id: batchId, state, expire_time: iso }), response({ batch_id: batchId, state, expires_at: Date.parse(iso) / 1000 }));
  assert.deepEqual(structuredClone(await f.batchStatus(key, batchId)), { total: 0, pending: 0, cancelled: 0, expiresAt: 0 });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(structuredClone(await f.batchStatus(key, batchId)), {
      total: 6, pending: 2, success: 1, errors: 1, cancelled: 2, expiresAt: Date.parse(iso)
    });
  }
  assert.ok(f.calls.every(c => c.method === 'GET' && c.url === base));
  for (const bad of [{ batch_id: 'other', state }, { batch_id: batchId },
    ...[{ num_pending: -1 }, { num_requests: 1 }, { num_pending: '0' }, { num_success: 3 },
      { num_error: -1 }, { num_success: '1' }].map(diff =>
      ({ batch_id: batchId, state: { ...state, ...diff } }))]) {
    const invalid = fixture(t, response(bad));
    await assert.rejects(invalid.batchStatus(key, batchId));
  }
});

test('only transient errors on the two read-only batch endpoints allow a bounded retry', async t => {
  const f = fixture(t, new Error('private'), response({}, 503), response({}, 401), response({}, 500));
  const allowed = e => safe(e) && e.name === 'FineLookupTransient';
  await assert.rejects(f.batchStatus(key, batchId), allowed);
  await assert.rejects(read(f), allowed);
  await assert.rejects(f.batchStatus(key, batchId), e => safe(e) && e.name !== 'FineLookupTransient');
  await assert.rejects(f.batchAdd(key,batchId,requestId,raw), e => safe(e) && e.name === 'FineSubmissionUncertain');
  assert.deepEqual(f.calls.map(c => c.method), ['GET','GET','GET','POST']);
});

test('results match IDs across pages, excluding pending and unrelated inputs and reasoning', async t => {
  const text = '\n {"pages":[]} ';
  const item = completion(
    { type: 'reasoning', content: [part('private')] },
    { ...message(part('private')), role: 'user' },
    message(part(text.slice(0, 6)), { type: 'input_text', text: 'private' }, part(text.slice(6))),
    { ...message(part('private')), phase: 'commentary' }
  );
  item.usage = { total_tokens: 374, cost_in_usd_ticks: 37756000 };
  const f = fixture(t, results([
    row(chat('private'), 'other'), row({ responses: { status: 'in_progress' } }, 'waiting'),
    { ...row(chat('private'), 'pending'), state: 'pending' }, row({ responses: item })
  ], 'next+=/'), results([row(chat('第二页', { usage: { total_tokens: 45, cost_in_usd_ticks: '105' } }), 'second')]));
  assert.deepEqual(await read(f, ['waiting', 'second', requestId, 'pending']), [
    { requestId, text, refusal: false, error: '', tokens: 374, usd: 37756000 / 1e10 },
    { requestId: 'second', text: '第二页', refusal: false, error: '', tokens: 45, usd: 105 / 1e10 }
  ]);
  assert.ok(f.calls.every(c => c.url.startsWith(base + '/results?') && c.method === 'GET'));
  assert.equal(new URL(f.calls[1].url).searchParams.get('pagination_token'), 'next+=/');
});

test('direct and wrapped results preserve raw malformed text and redact keys even across parts', async t => {
  const f = fixture(t, results([
    row(completion(message(part('malformed ' + key.slice(0, 4)), part(key.slice(4) + '\n')))),
    row({ responses: { output_text: 'second', usage: { total_tokens: -1, cost_in_usd_ticks: 0 } } }, 'second')
  ]));
  assert.deepEqual(await read(f, [requestId, 'second']), [
    { requestId, text: 'malformed 【已脱敏】\n', refusal: false, error: '', tokens: 0, usd: -1 },
    { requestId: 'second', text: 'second', refusal: false, error: '', tokens: 0, usd: 0 }
  ]);
});

test('both response formats preserve a refusal in preference to plausible text', async t => {
  const f = fixture(t, results([
    row({ responses: completion(message(part('unused'), { type: 'refusal', refusal: 'declined' })) }),
    row(chat(null, { choices: [{ message: { role: 'assistant', refusal: 'denied', content: 'unused' } }] }), 'second')
  ]));
  assert.deepEqual((await read(f, [requestId, 'second'])).map(a => [a.refusal, a.text]), [[true, 'declined'], [true, 'denied']]);
});

test('server and generation errors remain distinct from replies, and incomplete text cannot become a successful answer', async t => {
  const f = fixture(t, results([
    { batch_request_id: requestId, batch_result: { error: 'private ' + key } },
    row({ responses: { ...completion(message(part('unfinished'))), status: 'incomplete' } }, 'incomplete'),
    row(chat(null, { choices: [{ message: { content: 'truncated' }, finish_reason: 'length' }] }), 'short'),
    { batch_request_id: 'cancelled', state: 'cancelled' }
  ]));
  const rows = await read(f, [requestId, 'incomplete', 'short', 'cancelled']);
  assert.deepEqual(rows.map(a => a.text), ['', 'unfinished', 'truncated', '']);
  assert.ok(rows.every(a => a.error && safe({ message: a.error })));
});

test('malformed pages, duplicate answers and cursor loops never become a second billable submission', async t => {
  for (const pages of [[results([], 'x'), results([], 'x')], [response({})],
    [results([row(chat('a')), row(chat('b'))])], [results([row('unknown')])], [new Error(key)]]) {
    const bad = fixture(t, ...pages);
    await assert.rejects(read(bad), safe);
    assert.ok(bad.calls.every(c => c.method === 'GET'));
  }
});

test('cancel uses the batch action and verifies the returned batch identity', async t => {
  const f = fixture(t, response({ batch_id: batchId }), response({ batch_id: 'other' }));
  await f.batchCancel(key, batchId);
  await assert.rejects(f.batchCancel(key, batchId));
  assert.ok(f.calls.every(c => c.method === 'POST' && c.url === base + ':cancel'));
});

const receiptId = 'f15c114e-f47d-40ca-8d5c-8c23d656eeb6';
const timeout = () => Object.assign(new Error('private ' + key), { code: 2300028 });

test('only explicit payload and context rejections signal safe resizing', async t => {
  const f = fixture(t, response({ error: 'private' }, 413), response({ error: { code: 'context_length_exceeded' } }, 400),
    response({ error: 'unrelated' }, 400), results([{ batch_request_id: requestId, batch_result: { error: { code: 'input_too_long' } } }]));
  await assert.rejects(f.batchAdd(key, batchId, requestId, raw), e => e.name === 'FineRequestTooLarge' && safe(e) && e.message.includes('HTTP 413'));
  await assert.rejects(f.batchAdd(key, batchId, requestId, raw), e => e.name === 'FineRequestTooLarge' && safe(e));
  await assert.rejects(f.batchAdd(key, batchId, requestId, raw), e => e.name !== 'FineRequestTooLarge' && safe(e));
  assert.equal((await read(f))[0].tooLarge, true);
});

test('a paid output limit carries a retry hint for Responses, without treating a filter as a size rejection', async t => {
  const partial = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: 'partial' };
  const f = fixture(t, results([row({ responses: partial }), row({ responses: {
    ...partial, incomplete_details: { reason: 'content_filter' }
  } }, 'filter')]));
  const [limited, filtered] = await read(f, [requestId, 'filter']);
  assert.equal(limited.tooLarge, true);
  assert.equal(filtered.tooLarge, undefined);
});

const fileId = 'file_a128090d-f0c9-4873-bd84-e499777e7417';
const request = { ...input, instructions: '示例🌙\n第二行', input: [{role:'user', content:[
  {type:'input_text', text:'第 1 页'}, {type:'input_image',image_url:'data:image/jpeg;base64,/9j/'}]}] };
const jsonl = body => JSON.stringify({custom_id:receiptId, method:'POST', url:'/v1/responses', body}) + '\n';
const file = {id:fileId, filename:receiptId+'.jsonl', created_at:1900000000, expires_at:1900086400,
  bytes: Buffer.byteLength(jsonl(request))};
const uploaded = (f, progress = () => {}) => f.uploadBatchFile(key, receiptId, JSON.stringify(request), progress);
const fileBatch = {batch_id:batchId, name, input_file_id:fileId};
const createFile = f => f.createFileBatch(key, name, fileId);
const findFile = f => f.findFileBatch(key, name, fileId);

test('direct requests and UTF-8 JSONL preserve the selected model instead of using a default', async t => {
  const selected = { ...request, model: 'grok-4.20-0309-non-reasoning' };
  const f = fixture(t, response({}), response({ ...file, bytes: Buffer.byteLength(jsonl(selected)) }));
  await f.batchAdd(key, batchId, requestId, JSON.stringify(selected));
  await f.uploadBatchFile(key, receiptId, JSON.stringify(selected), () => {});
  assert.equal(JSON.parse(f.calls[0].extraData).batch_requests[0].batch_request.responses.model, selected.model);
  assert.equal(JSON.parse(Buffer.from(f.calls[1].multiFormDataList[1].data).toString('utf8')).body.model, selected.model);
});

test('JSONL ships a single UTF-8 Responses request with expiry first, then creates a batch by file ID', async t => {
  const f = fixture(t, response(file), response(fileBatch));
  const events = [];
  assert.equal(await uploaded(f,(sent,total)=>events.push([sent,total])), fileId);
  assert.deepEqual(events,[[120,200],[200,200]]);
  const upload = f.calls[0];
  assert.equal(upload.url,root+'/files');
  assert.equal(upload.method,'POST');
  assert.equal(upload.extraData,undefined);
  assert.equal(upload.header['Content-Type'],'multipart/form-data');
  const [expiry, part] = upload.multiFormDataList;
  assert.equal(upload.multiFormDataList.length,2);
  assert.deepEqual(structuredClone(expiry),{name:'expires_after',contentType:'text/plain',data:'86400'});
  assert.equal(part.name,'file');
  assert.equal(part.remoteFileName,file.filename);
  assert.equal(part.contentType,'application/jsonl');
  assert.equal(Buffer.from(part.data).toString('utf8'),jsonl(request));
  assert.equal(part.data.byteLength,file.bytes);
  assert.equal(await createFile(f), batchId);
  assert.equal(f.calls[1].url,root+'/batches');
  assert.deepEqual(JSON.parse(f.calls[1].extraData),{name,input_file_id:fileId});
});

test('a 100-page 17.6 MB gallery preserves all image bytes in a single compact JSONL record', async t => {
  const content = [];
  for (let i = 0; i < 100; i++) {
    content.push({type:'input_text',text:'index='+i});
    content.push({type:'input_image',image_url:'data:image/jpeg;base64,'+Buffer.alloc(i===0?176135:176123,i).toString('base64')});
  }
  const data = {...request,input:[{role:'user',content}]};
  const line = jsonl(data);
  const bytes = Buffer.byteLength(line);
  assert.ok(bytes > 23480000 && bytes < 25000000);
  const f = fixture(t,response({...file,bytes}));
  assert.equal(await f.uploadBatchFile(key,receiptId,JSON.stringify(data),()=>{}),fileId);
  const decoded = Buffer.from(f.calls[0].multiFormDataList[1].data);
  assert.equal(decoded.byteLength,bytes);
  assert.ok(decoded.equals(Buffer.from(line)));
  assert.equal(f.calls.length,1);
});

test('bad file identifiers, multiple JSONL records, oversized lines and wrong providers fail before transmitting', async t => {
  const f = fixture(t);
  for (const bad of [key, '../abc','file_private?path=1','other1','', 'file-'+key]) {
    await assert.rejects(f.uploadBatchFile(key,bad,raw,()=>{}),safe);
    await assert.rejects(f.createFileBatch(key,name,bad),safe);
    await assert.rejects(f.findFileBatch(key,name,bad),safe);
    await assert.rejects(f.deleteBatchFile(key,bad),safe);
  }
  for (const bad of [raw+'\n'+raw,'[]',JSON.stringify({...input,model:'other'}),JSON.stringify({...input,store:true})]) {
    await assert.rejects(f.uploadBatchFile(key,receiptId,bad,()=>{}),safe);
  }
  await assert.rejects(f.uploadBatchFile(key,receiptId,' '.repeat(25000001),()=>{}),e=>e.name==='FineRequestTooLarge');
  assert.equal(f.calls.length,0);
});

test('file upload never infers on uncertain receipt and cleans up mismatched sizes or permanent files', async t => {
  for(const bad of [response({}),response({...file,id:'../private'}),response({...file,filename:'private'}),
    response({message:'private '+key},500),timeout()]) {
    const f = fixture(t,bad);
    await assert.rejects(uploaded(f),e=>safe(e) && e.name!=='FineSubmissionUncertain');
    assert.equal(f.calls.length,1);
  }
  for(const bad of [{expires_at:undefined},{expires_at:null},{expires_at:file.expires_at+1},{bytes:file.bytes-1}]) {
    const f = fixture(t,response({...file,...bad}),response({deleted:true}));
    await assert.rejects(uploaded(f),e=>safe(e) && e.message.includes('已清理文件'));
    assert.deepEqual(f.calls.map(c=>[c.method,c.url]),[['POST',root+'/files'],['DELETE',root+'/files/'+fileId]]);
  }
});

test('a lost file batch receipt always reconciles by random name with GET only and never repeats a billable POST', async t => {
  for(const bad of [timeout(),response({code:'internal_error', message:'private '+key},500),
    response({...fileBatch,input_file_id:'file_wrong'}),response({...fileBatch,name:'private'}),
    response({}),{responseCode:204},response({batch_id:'../other',name})]) {
    const cursor = 'more+/=';
    const f=fixture(t,bad,response({batches:[{batch_id:'another', name:'other'}],pagination_token:cursor}),
      response({batches:[fileBatch]}));
    await assert.rejects(createFile(f),e=>safe(e) && e.name==='FineSubmissionUncertain');
    assert.equal(await findFile(f),batchId);
    assert.deepEqual(f.calls.map(c=>c.method),['POST','GET','GET']);
    assert.equal(new URL(f.calls[2].url).searchParams.get('pagination_token'),cursor);
  }
  const f = fixture(t,response({batches:[]}),response({batches:[{name,batch_id:batchId}]}));
  assert.equal(await findFile(f),'');
  assert.equal(await findFile(f),batchId);
});

test('invalid, inconsistent or ambiguous file batch metadata never triggers another submission',async t=>{
  for (const pages of [[response({batches:[{...fileBatch,input_file_id:'file_other'}]})],
    [response({batches:[fileBatch,{...fileBatch,batch_id:'different'}]})], [response({batches:[{}]})], [response({})],
    [response({batches:[],pagination_token:'loop'}),response({batches:[],pagination_token:'loop'})]]) {
    const f = fixture(t,...pages);
    await assert.rejects(findFile(f),safe);
    assert.ok(f.calls.every(c=>c.method==='GET'));
  }
});

test('file batch ingestion errors use cancellation markers and delete is idempotent',async t=>{
  const state={num_requests:0,num_pending:0};
  const stopped={...fileBatch,state,cancel_time:'2026-12-31T00:00:00Z'};
  const f = fixture(t,response(stopped),response({...stopped,cancel_by_xai_message:'private '+key}),
    response({...stopped,cancel_time:'invalid'}),response({},404),{responseCode:204},response({message:key},503));
  const normal = await f.batchStatus(key,batchId);
  assert.equal(normal.stopped,true);
  assert.equal(normal.failedFile,undefined);
  const failure = await f.batchStatus(key,batchId);
  assert.equal(failure.failedFile,true);
  assert.equal(JSON.stringify(failure).includes('private'),false);
  assert.equal((await f.batchStatus(key,batchId)).stopped,undefined);
  await f.deleteBatchFile(key,fileId);
  await f.deleteBatchFile(key,fileId);
  await assert.rejects(f.deleteBatchFile(key,fileId),safe);
  assert.ok(f.calls.slice(3).every(c=>c.method==='DELETE' && c.url===root+'/files/'+fileId));
});

test('5xx diagnostics retain safe error codes, byte count and elapsed time without raw headers or service text',async t=>{
  const f = fixture(t,response({error:{code:'internal_error',message:'private '+key}},500),
    response({error:{code:'private',message:key}},502),response({code:'private'},503));
  await assert.rejects(f.batchAdd(key,batchId,requestId,raw),e=>safe(e) && e.name==='FineSubmissionUncertain' &&
    /HTTP 500.*internal_error.*\d+ 字节.*\d+ ms/.test(e.message));
  await assert.rejects(createFile(f),e=>safe(e) && /HTTP 502.*字节.*ms/.test(e.message));
  await assert.rejects(uploaded(f),e=>safe(e) && e.message.includes(file.bytes+' 字节'));
});

const imageUrl = 'https://files-cdn.x.ai/ZsqeMtdcSYWPPHTQdxXDKQ/' + fileId + '.jpg';
const expires = Math.floor(Date.now()/1000) + 172800;
const imageFile = {id:fileId, filename:receiptId+'.jpg', bytes:4, created_at:expires-172800, expires_at:expires};
const publicImage = {public_url:imageUrl, expires_at:expires};
const uploadedPage = (f, data = Uint8Array.of(255,216,255,1).buffer) =>
  f.uploadFineImage(key,imageFile.filename,'image/jpeg',data,()=>{});
const privatePath = root + '/files/' + fileId;
const publicPath = privatePath + '/public-url';

test('page uploads preserve the image bytes, use a private 48 h receipt, then inherit its expiry without extending it',async t=>{
  for (const [mime,ext,signature] of [
    ['image/jpeg','jpg',[255,216,255,1]], ['image/png','png',[137,80,78,71,13,10,26,10]],
    ['image/webp','webp',[82,73,70,70,0,0,0,0,87,69,66,80]]
  ]) {
    const filename=receiptId+'.'+ext;
    const url=imageUrl.slice(0,-3)+ext;
    const link=response({...publicImage,public_url:url});
    const completed=response({...imageFile,filename,bytes:signature.length});
    const f=fixture(t,completed,link,link,response({deleted:true,id:fileId}));
    const progress=[];
    const saved=await f.uploadFineImage(key,filename,mime,Uint8Array.from(signature).buffer,
      (sent,total)=>progress.push([sent,total]));
    assert.deepEqual(structuredClone(saved),{id:fileId,expiresAt:expires*1000});
    assert.deepEqual(progress,[[120,200],[200,200]]);
    assert.equal(f.calls.length,1);
    const [expiry,part]=f.calls[0].multiFormDataList;
    assert.deepEqual(structuredClone(expiry),{name:'expires_after',contentType:'text/plain',data:'172800'});
    assert.equal(part.name,'file');
    assert.equal(part.remoteFileName,filename);
    assert.equal(part.contentType,mime);
    assert.deepEqual([...new Uint8Array(part.data)],signature);
    for (let i=1;i<=2;i++) {
      const result=await f.publishFineImage(key,fileId);
      assert.deepEqual(structuredClone(result),{url,expiresAt:expires*1000});
      assert.equal(f.calls[i].extraData,'{}');
      assert.ok(f.validFineImageUrl(url,fileId));
      assert.ok(f.validFineImageUrl(url.replace('x.ai','grok.com')));
    }
    await f.removeFineImage(key,fileId);
    assert.deepEqual(f.calls.map(c=>[c.method,c.url]),[
      ['POST',root+'/files'],['POST',publicPath],['POST',publicPath],['DELETE',privatePath]
    ]);
  }
});

test('bad names, arbitrary file types, empty or too-large pages and unsafe file IDs never reach Grok',async t=>{
  const f=fixture(t);
  for (const [name,mime] of [['user.jpg','image/jpeg'],[receiptId+'.png','image/jpeg'],
    [receiptId+'.jpg','image/gif'],[receiptId+'.webp','text/html'],[receiptId+'.jpg\r\nX: bad','image/jpeg']]) {
    await assert.rejects(f.uploadFineImage(key,name,mime,new ArrayBuffer(16),()=>{}),safe);
  }
  for (const id of ['',key,'file_'+key,'file_abc/../secret','../abc','other_id','file_ab?token=1','file_ab\n']) {
    await assert.rejects(f.publishFineImage(key,id),safe);
    await assert.rejects(f.removeFineImage(key,id),safe);
  }
  await assert.rejects(uploadedPage(f,new ArrayBuffer(25*1024*1024+1)),/25 MiB/);
  await assert.rejects(uploadedPage(f,new ArrayBuffer(0)),/25 MiB/);
  assert.equal(f.calls.length,0);
});

test('file uploads reject unsafe receipts and never publish a missing, mismatched or overlong lease',async t=>{
  for (const diff of [{bytes:1},{created_at:0},{expires_at:null},{expires_at:expires+1}]) {
    const f=fixture(t,response({...imageFile,...diff}),response({deleted:true,id:fileId}));
    await assert.rejects(uploadedPage(f),safe);
    assert.deepEqual(f.calls.map(c=>c.method),['POST','DELETE']);
  }
  for (const missing of [timeout(),response({}),response({...imageFile,id:'private'}),
    response({...imageFile,filename:'private.png'}),response({message:'private '+key},503)]) {
    const f=fixture(t,missing);
    await assert.rejects(uploadedPage(f),e=>safe(e)&&e.name!=='FineSubmissionUncertain');
    assert.equal(f.calls.length,1);
  }
});

test('image links are bound to the requested file and a narrow HTTPS origin, rejecting redirects, lookalikes and traversal',async t=>{
  const f=fixture(t);
  for (const bad of [null, {}, '', imageUrl.replace('https','http'), imageUrl.replace('x.ai','x.ai.private'),
    imageUrl.replace('x.ai','x.ai@private.com'), imageUrl.replace('x.ai','x.ai:443'),
    imageUrl.replace('cdn.x.ai/','cdn.x.ai/../'), imageUrl.replace('cdn.x.ai/','cdn.x.ai/%2f'),
    imageUrl.replace('cdn.x.ai/','cdn.x.ai/./'), imageUrl.replace('cdn.x.ai/','cdn.x.ai//'),
    imageUrl.replace('cdn.x.ai/','cdn.x.ai/extra/'), imageUrl+'\n', imageUrl+'?token=1',
    imageUrl+'#fragment', imageUrl+'.txt', imageUrl.replace(fileId, 'other')]) {
    assert.equal(f.validFineImageUrl(bad),false);
  }
  assert.equal(f.validFineImageUrl(imageUrl,'file_wrong'),false);
  assert.equal(f.validFineImageUrl(imageUrl.replace('.jpg','.jpeg')),true);
});

test('a malformed or out-of-range publication receipt attempts to revoke the URL and never exposes it',async t=>{
  for (const diff of [{expires_at:null},{expires_at:String(expires)},{expires_at:expires+3600},
    {public_url:imageUrl.replace('x.ai','x.ai.private')},{public_url:imageUrl.replace(fileId,'file_wrong')},
    {public_url:imageUrl.replace('ZsqeMtdcSYWPPHTQdxXDKQ',key)}]) {
    const f=fixture(t,response({...publicImage,...diff}),response({revoked:true}));
    await assert.rejects(f.publishFineImage(key,fileId),e=>safe(e)&&!e.message.includes('files-cdn'));
    assert.deepEqual(f.calls.map(c=>[c.method,c.url]),[['POST',publicPath],['POST',publicPath+'/revoke']]);
  }
  const failed=fixture(t,response({}),response({message:'private '+key},403));
  await assert.rejects(failed.publishFineImage(key,fileId),e=>safe(e)&&e.message.includes('撤销'));
});

test('expired image IDs allow replacement but transport failures and quota rejections do not request more uploads',async t=>{
  for (const expired of [response({},404),response({},410),response({...publicImage,expires_at:expires-180000})]) {
    const f=fixture(t,expired);
    await assert.rejects(f.publishFineImage(key,fileId),e=>safe(e)&&e.name==='FineImageExpired');
    assert.equal(f.calls.length,1);
  }
  for (const failure of [timeout(),response({message:'private'},403),response({},307),response({},429)]) {
    const f=fixture(t,failure);
    await assert.rejects(f.publishFineImage(key,fileId),e=>safe(e)&&e.name!=='FineImageExpired'&&
      (failure.responseCode!==429||e.message.includes('1000')));
    assert.equal(f.calls.length,1);
  }
});

test('deletion tolerates expiration and attempts independent link revocation before reporting an unconfirmed delete',async t=>{
  for (const done of [response({},404),{responseCode:204},response({id:fileId,deleted:true})]) {
    const f=fixture(t,done);
    await f.removeFineImage(key,fileId);
    assert.equal(f.calls.length,1);
  }
  for (const failed of [response({id:'file_wrong',deleted:true}),response({id:fileId,deleted:false}),
    response({message:'private '+key},500),timeout()]) {
    const f=fixture(t,failed,response({revoked:true,public_url:imageUrl}));
    await assert.rejects(f.removeFineImage(key,fileId),e=>safe(e)&&!e.message.includes('files-cdn'));
    assert.deepEqual(f.calls.map(c=>[c.method,c.url]),[['DELETE',privatePath],['POST',publicPath+'/revoke']]);
  }
});
