import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = name =>
  readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const validators = vm.runInNewContext(stripTypeScriptTypes(source('FineBatchApi') +
  '\n;({validFineImageUrl,validFineModel})'));
const code = ['FineNotice', 'FinePlan', 'FineText', 'FineApi'].map(source).join('\n');
const api = vm.runInNewContext(stripTypeScriptTypes(code +
  '\n;({fineRequest, fineImageContext, fineBackground, fineDecode, fineReceive, FINE_DECLARATION})'), validators);
const key = 'xai-example-private-key';
const model = 'grok-4.7';
const input = {
  title: '演示画廊', titleJpn: 'テスト', language: 'Japanese', pages: 6, token: key,
  uploader: 'anonymous', detailUrl: 'https://hidden.example', tagGroups: [
    { name: 'Artist:', tags: ['示例作者'] }, { name: 'character', tags: ['小王'] },
    { name: 'other', tags: ['private'] }
  ]
};
const job = { background: api.fineBackground(input), record: input };
const ctx = api.fineImageContext(job, [2, 5]);
const images = ['data:image/jpeg;base64,/9j/', 'data:image/webp;base64,UklGRg=='];
const files = ['https://files-cdn.x.ai/temporary_demoA/file_one.jpg', 'https://files-cdn.grok.com/demoB/file_two.webp'];
const rect = { left: 50, top: 0, right: 950, bottom: 1000, text: ' 等一下！ ' };
const page = { index: 2, complete: true, regions: [rect] };
const blank = { index: 5, complete: true, regions: [] };
const good = { status: 'inline', reason: 'none', pages: [page, blank] };

async function decode(value, patch = {}) {
  const answer = { requestId: 'group1', text: typeof value === 'string' ? value : JSON.stringify(value),
    tokens: 19, usd: 0.0000035, error: '', refusal: false, ...patch };
  const saved = [];
  const result = await api.fineDecode(answer, key, async (kind, text) => { saved.push({kind, text}); });
  return { saved, result: structuredClone(result) };
}

test('each image follows its original page number in a single Responses input, without external tools', () => {
  const body = JSON.parse(api.fineRequest(ctx, model, images));
  assert.deepEqual(Object.keys(body).sort(), ['input', 'instructions', 'model', 'store', 'text']);
  assert.equal(body.model, model);
  assert.equal(body.store, false);
  assert.ok(body.instructions.startsWith('提交者声明，' + api.FINE_DECLARATION));
  assert.doesNotMatch(body.instructions, /Beta|额度消耗|请避免上传/);
  assert.match(body.instructions, /每次请求独立.*本次请求内.*不得输出图片地址.*缺失.*加载失败.*不能当作无字页/);
  assert.doesNotMatch(body.instructions, /预读|全书翻译设定|另一组的结果/);
  assert.match(body.instructions, /简体中文.*通读.*统一专名.*竖排.*忽略.*左上角.*1000.*complete=false/);
  assert.match(body.instructions, /必填 kind.*对白.*独白用 dialogue.*旁白.*横幅用 caption.*标题用 title.*音效用 effect/);
  assert.match(body.instructions, /紧贴原文字块.*同段多行或多列合为一框.*排除气泡边缘.*"kind":"dialogue"/);
  assert.match(body.instructions, /同一原文字块只给一版译文.*不同气泡中确实重复的台词按原位置分别保留/);
  assert.deepEqual(body.input, [{ role: 'user', content: [
    {type: 'input_text', text: '作品资料和本组页码\n' + ctx},
    {type: 'input_text', text: 'index=2'}, {type: 'input_image', image_url: images[0]},
    {type: 'input_text', text: 'index=5'}, {type: 'input_image', image_url: images[1]}
  ]}]);
  const {format} = body.text;
  assert.equal(format.type, 'json_schema');
  assert.equal(format.strict, true);
  const schema = format.schema;
  const p = schema.properties.pages.items;
  const r = p.properties.regions.items;
  for (const node of [schema,p,r]) {
    assert.equal(node.additionalProperties, false);
    assert.deepEqual(node.required.sort(), Object.keys(node.properties).sort());
  }
  assert.deepEqual(Object.keys(r.properties).sort(), ['bottom','kind','left','right','text','top']);
  assert.deepEqual(r.properties.kind, { type:'string', enum:['dialogue','caption','title','effect'] });
  assert.equal(r.properties.bottom.type, 'integer');
});

test('rebuilds a small allowlist of metadata and excludes links, source URLs, tokens and unknown tags', () => {
  assert.deepEqual(JSON.parse(ctx), {gallery: { title: input.title, originalTitle: input.titleJpn, language: 'Japanese',
    pages: 6, tags: {artist: ['示例作者'], character: ['小王']} }, indices: [2,5]});
  const background = JSON.stringify({ ...input, title: 'file:///secret', tags: { artist: ['https://host/secret'], other: [key] } });
  assert.doesNotMatch(api.fineImageContext({record:input,background}, [0]), /private|secret|anonymous|https:|file:/);
  assert.throws(() => api.fineImageContext({ record: input, background: 'invalid' }, [0]), /资料/);
});

test('the documented translation schema and instructions follow current requests', () => {
  const sample = JSON.parse(readFileSync(new URL('../docs/grok-translation-request.example.json', import.meta.url), 'utf8'));
  const body = sample.batch_requests[0].batch_request.responses;
  const gallery = body.input[0].content[0].text.split('\n')[1];
  const links = body.input[0].content.filter(p => p.type === 'input_image').map(p => p.image_url);
  assert.ok(links.length === 2 && links.every(link => validators.validFineImageUrl(link)));
  assert.deepEqual(body,JSON.parse(api.fineRequest(gallery,body.model,links)));
  const request = JSON.parse(api.fineRequest(gallery, body.model, images));
  assert.equal(body.instructions, request.instructions);
  assert.deepEqual(body.text.format, request.text.format);
});

test('rejects inconsistent numbering, leaked fields, external references and unsupported models', () => {
  const normal = JSON.parse(ctx);
  for (const patch of [{extra:key}, {gallery:{...normal.gallery, cookie:key}}, {indices:[0,0]},
    {indices:[-1,1]}, {indices:[2,6]}, {indices:[0,0.2]}, {indices:[1]}, {indices:[]}] ) {
    assert.throws(() => api.fineRequest(JSON.stringify({...normal, ...patch}), model, images));
  }
  for (const url of ['https://host/image.png', 'file:///path', 'data:image/gif;base64,R0lG']) {
    assert.throws(() => api.fineRequest(ctx, model, [url, images[0]]), /本地/);
  }
  for (const rejected of ['other', ' grok-4.7', 'grok-4.7/../../files', 'grok-4.7?key=value',
    'grok-4.7\n', 'grok-imagine-image-2.0', 'grok-voice', 'grok-tts']) {
    assert.throws(() => api.fineRequest(ctx, rejected, images), /模型/);
  }
});

test('the selected image-capable model is identical for direct input and temporary file URLs', () => {
  for (const chosen of ['grok-4.6', 'grok-4.5']) {
    const inline = JSON.parse(api.fineRequest(ctx,chosen,images));
    const hosted = JSON.parse(api.fineRequest(ctx,chosen,files));
    assert.equal(inline.model,chosen);
    assert.equal(hosted.model,chosen);
    assert.equal(hosted.instructions,inline.instructions);
    assert.deepEqual(hosted.text,inline.text);
  }
});

test('preserves the original reply, converts integer coordinates once and retains empty pages', async () => {
  const raw = ' \n' + JSON.stringify(good) + '\n';
  const {result, saved} = await decode(raw);
  assert.deepEqual(saved, [{kind:'output_text', text:raw}]);
  assert.deepEqual(result, {state:'done', error:'', pages:[
    {index:2, regions:[{x:0.05, y:0, width:0.9, height:1, text:'等一下！'}]},
    {index:5, regions:[]}
  ], tokens:19, usd:0.0000035});
  await assert.rejects(api.fineDecode({text:raw}, key, async () => { throw new Error('disk'); }), /disk/);
});

test('passes each supported kind to the reader and keeps old five-field replies untagged', async () => {
  const kinds = ['dialogue','caption','title','effect'];
  const regions = kinds.map(kind => ({...rect, kind}));
  const {result} = await decode({...good, pages:[{...page, regions}, {...blank, regions:[rect]}]});
  assert.equal(result.state, 'done');
  assert.deepEqual(result.pages[0].regions, kinds.map(kind =>
    ({x:0.05, y:0, width:0.9, height:1, text:'等一下！', kind})));
  assert.equal(Object.hasOwn(result.pages[1].regions[0], 'kind'), false);
});

test('invalid coordinates, unsupported kinds or empty translations never reach the reader', async () => {
  for (const patch of [{left:-1}, {left:950}, {right:1001}, {bottom:0}, {bottom:1.2}, {top:'1'}, {text:''},
    {text:' '.repeat(3)}, {text:'\x00'}, {text:'a'.repeat(721)}, {extra:true}, {kind:'dialogue',extra:true},
    {kind:'other'}, {kind:''}, {kind:null}, {kind:1}, {kind:['title']}]) {
    const {result} = await decode({...good, pages:[{...page, regions:[{...rect, ...patch}]}]});
    assert.equal(result.state, 'failed');
    assert.equal(result.reread, true);
    assert.deepEqual(result.pages, []);
  }
});

test('distinguishes an explicit blank group from empty output, missing page data and contradictory claims', async () => {
  const exact = {...good, status:'no_text',pages:[blank]};
  assert.equal((await decode(exact)).result.state, 'done');
  for (const bad of ['', 'bad JSON', {}, {...good,pages:[]}, {...good,pages:[blank]}, {...good,status:'no_text'},
    {...exact,pages:[blank, {...page, complete:false}]}, {...good, pages:[page,page]}, {...good,reason:'unknown'}]) {
    const {result} = await decode(bad);
    assert.equal(result.state, 'failed');
    assert.equal(result.reread, true);
  }
});

test('keeps good pages of incomplete groups but rejects any unexpected completed page', async () => {
  const group = {requestId:'group1', indices:[2,5]};
  for (const extra of [{...blank, complete:false}, {...blank,index:4}]) {
    const {result} = await decode({...good,pages:[page,extra]});
    const j = { sheets:Array.from({length:6}, () => ({done:false})), pending:[group], completed:0,
      tokens:0, usd:-1, submitted:2 };
    assert.ok(api.fineReceive(j,group,result));
    assert.equal(j.completed,extra.complete ? 0 : 1);
    assert.equal(j.sheets[2].done,!extra.complete);
    assert.equal(j.sheets[4].done,false);
    assert.equal(j.submitted,j.completed);
  }
});

test('saves refusals and malformed replies with redaction and never prints untrusted diagnostics', async () => {
  for (const refusal of [true,false]) {
    const {saved,result} = await decode('private reply ' + key, {refusal});
    assert.deepEqual(saved,[{kind:refusal ? 'refusal':'output_text', text:'private reply 【已脱敏】'}]);
    assert.doesNotMatch(result.error,/private|xai-/);
    assert.equal(result.state,'failed');
    assert.equal(!!result.reread,!refusal);
  }
  for (const status of ['refused','failed','unreadable']) {
    const {result} = await decode({status, reason:'private reason', pages:[]});
    assert.equal(result.reread,false);
    assert.match(result.error,/reason=unknown/);
    assert.doesNotMatch(result.error,/private/);
  }
  assert.match((await decode({status:'refused', reason:'content_policy', pages:[]})).result.error,/内容限制/);
  assert.equal((await decode(good,{error:'输出不完整'})).result.state,'failed');
});

test('reference thumbnails surround the targets but are excluded from the strict output schema', () => {
  const targets = api.fineImageContext(job,[2,3]);
  const refs = [0,1,4,5].map(index=>({index,url:'data:image/jpeg;base64,/9j/'}));
  const request = JSON.parse(api.fineRequest(targets,model,images,refs));
  const markers = request.input[0].content.map(p=>p.text).filter(s=>s?.includes('index='));
  assert.deepEqual(markers.map(s=>Number(s.split('=')[1])),[0,1,2,3,4,5]);
  assert.equal(markers.filter(s=>s.startsWith('参考页')).length,4);
  const page = request.text.format.schema.properties.pages.items;
  assert.deepEqual(page.properties.index.enum,[2,3]);
  assert.equal(page.properties.regions.items.properties.bottom.maximum,1000);
  assert.equal(page.properties.regions.items.properties.top.minimum,0);
  assert.throws(()=>api.fineRequest(targets,model,images,[{...refs[0],index:2}]));
  assert.throws(()=>api.fineRequest(targets,model,images,[{...refs[0],url:'https://host/image.png'}]));
  assert.throws(()=>api.fineRequest(targets,model,images,'{}'));
});

test('Files images and inline reference pages use the same translation prompt and chronological page markers', () => {
  const refs = [{index:4,url:images[1]}, {index:1,url:images[0]}];
  const request = JSON.parse(api.fineRequest(ctx,model,files,refs));
  const inline = JSON.parse(api.fineRequest(ctx,model,images));
  assert.equal(request.instructions, inline.instructions);
  assert.deepEqual(request.text,inline.text);
  const parts = request.input[0].content;
  assert.deepEqual(parts.filter(p=>p.type==='input_image').map(p=>p.image_url),
    [images[0],files[0],images[1],files[1]]);
  assert.deepEqual(parts.filter(p=>p.type==='input_text').map(p=>p.text),[
    '作品资料和本组页码\n'+ctx,'参考页，禁止输出 index=1','index=2','参考页，禁止输出 index=4','index=5'
  ]);
  assert.deepEqual(request.text.format.schema.properties.pages.items.properties.index.enum,[2,5]);
  assert.equal(request.store,false);
  assert.equal(request.tools,undefined);
  for (const bad of [files[0].replace('https','http'), files[0].replace('x.ai','x.ai.example'),
    files[0]+'?token=other', files[0].replace('demoA','demoA/..'), files[0].replace('file_one.jpg','image.jpg'),
    images[0]+' https://host/file.png', files[0]+'\n']) {
    assert.throws(()=>api.fineRequest(ctx,model,[bad,files[1]]), e=>!e.message.includes('temporary'));
    assert.throws(()=>api.fineRequest(ctx,model,files,[{index:1,url:bad}]));
  }
});

test('echoed public links are removed from stored output, partial JSON, refusals, errors and translation fields', async () => {
  for (const url of files) {
    const hidden = /files-cdn|temporary_demoA|file_one|file_two|demoB/;
    const variants = [url, url.replaceAll('/', '\\/'), encodeURIComponent(url),
      [...url].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4,'0')).join('')];
    for (const value of variants) {
      const raw = JSON.stringify(good).replace(' 等一下！ ', '等一下！' + value);
      const {result,saved} = await decode(raw);
      assert.equal(result.state,'done');
      assert.equal(result.pages[0].regions[0].text,'等一下！【图片链接已脱敏】');
      assert.doesNotMatch(saved[0].text, hidden);
      assert.doesNotMatch(saved[0].text, /%2[fF]|\\u00/);
      for (const refusal of [true,false]) {
        const answer = await decode('bad ' + value, {refusal,error:'bad '+value});
        assert.equal(answer.saved[0].text,'bad 【图片链接已脱敏】');
        assert.doesNotMatch(answer.result.error,hidden);
      }
    }
  }
  const ordinary = String.raw`原样保留 \u3002 \/ %2F`;
  assert.equal((await decode(ordinary)).saved[0].text,ordinary);
  assert.equal((await decode(ordinary + ' ' + files[0])).saved[0].text,ordinary + ' 【图片链接已脱敏】');
});
