import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { crc32, deflateSync } from 'node:zlib';

const source = fs.readFileSync(new URL('../entry/src/main/ets/reader/translation/FineLayers.ets', import.meta.url), 'utf8');
const script = new vm.Script(stripTypeScriptTypes(source.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
  '\n;({fineLayerPath, writeFineLayer, hasFineLayer, removeFineLayers})'));

function chunk(type, data = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(red = 255, width = 1) {
  const header = Buffer.from([0,0,0,1,0,0,0,1,8,6,0,0,0]);
  header.writeUInt32BE(width);
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
    chunk('IDAT', deflateSync(Buffer.from([0,red,5,9,255]))),chunk('IEND')]);
  return Uint8Array.from(bytes).buffer;
}

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(),'fine-layers-'));
  t.after(() => fs.rmSync(dir,{ recursive:true, force:true }));
  const root = join(dir,'grok-batch-translations');
  fs.mkdirSync(root);
  const positions = new Map();
  const reads = [];
  const events = [];
  const io = {
    OpenMode:{ READ_ONLY:fs.constants.O_RDONLY, WRITE_ONLY:fs.constants.O_WRONLY, TRUNC:fs.constants.O_TRUNC,
      CREATE:fs.constants.O_CREAT, NOFOLLOW:fs.constants.O_NOFOLLOW, NONBLOCK:fs.constants.O_NONBLOCK },
    accessSync:fs.existsSync, mkdirSync:fs.mkdirSync, lstatSync:fs.lstatSync,
    rmdirSync:path => fs.rmSync(path,{ recursive:true }), unlinkSync:fs.unlinkSync,
    renameSync:(from,to) => { events.push('rename'); fs.renameSync(from,to); },
    open:async (path,mode) => ({ fd:fs.openSync(path,mode) }),
    close:async file => { events.push('close'); positions.delete(file.fd); fs.closeSync(file.fd); },
    stat:async fd => fs.fstatSync(fd),
    write:async (fd,data,{length}) => { events.push('write'); return fs.writeSync(fd,new Uint8Array(data),0,length); },
    fsync:async fd => { events.push('sync'); fs.fsyncSync(fd); },
    lseek:(fd,pos) => positions.set(fd,pos),
    read:async (fd,data) => {
      reads.push(data.byteLength);
      return fs.readSync(fd,new Uint8Array(data),0,data.byteLength,positions.get(fd) ?? null);
    }
  };
  const zlib = { createChecksumSync:() => ({crc32:async (init,bytes) => crc32(new Uint8Array(bytes),init)}) };
  const api = script.runInNewContext({fileIo:io,zlib});
  const id = randomUUID();
  const path = api.fineLayerPath(dir,id,2);
  const write = (data, active=()=>true) => api.writeFineLayer(dir,id,2,data,active);
  const ready = () => api.hasFineLayer(dir,id,2);
  return {api,dir,root,id,path,write,ready,io,reads,events};
}

test('a page becomes a resumable checkpoint only after a complete synced PNG is renamed', async t => {
  const {dir,root,id,path,write,ready,reads,events} = fixture(t);
  assert.equal(path, join(root,id+'.layers','2.png'));
  assert.equal(await ready(),false);
  assert.equal(fs.existsSync(dirname(path)),false);
  fs.mkdirSync(dirname(path));
  fs.writeFileSync(path+'.tmp','aborted');
  assert.equal(await ready(),false);
  const data = png();
  await write(data);
  assert.deepEqual(events,['write','sync','close','rename']);
  assert.equal(fs.existsSync(path+'.tmp'),false);
  assert.deepEqual(fs.readFileSync(path),Buffer.from(data));
  assert.equal(await ready(),true);
  assert.deepEqual(reads,[41,12]);
  assert.deepEqual(fs.readdirSync(dir),['grok-batch-translations']);
});

test('malformed, truncated, oversized and CRC-damaged PNGs cannot replace a valid layer', async t => {
  const {write,path,ready} = fixture(t);
  const data = png();
  await write(data);
  for (const bad of [data.slice(0,10),data.slice(0,-1),png(40,4000),new ArrayBuffer(100)]) {
    await assert.rejects(write(bad));
  }
  for (const offset of [0,12,33,43,52,data.byteLength-1]) {
    const copy = data.slice(0);
    new Uint8Array(copy)[offset] ^= 1;
    await assert.rejects(write(copy));
  }
  assert.deepEqual(fs.readFileSync(path),Buffer.from(data));
  for (const bad of [Buffer.from(data.slice(0,-1)),Buffer.from(png(40,4000)),Buffer.alloc(100)]) {
    fs.writeFileSync(path,bad);
    assert.equal(await ready(),false);
  }
});

test('short writes, fsync failures and cancellation before commit keep the previous page intact', async t => {
  const {write,path,io} = fixture(t);
  const original = png();
  await write(original);
  const normal = {...io};
  for (const kind of ['write','fsync','close','renameSync']) {
    let active = true;
    if (kind === 'close') io.close = async file => { await normal.close(file); active=false; };
    else if (kind === 'write') io.write = async (fd,data) => normal.write(fd,data,{length:10});
    else io[kind] = () => { throw new Error('disk full'); };
    await assert.rejects(write(png(12),()=>active));
    assert.deepEqual(fs.readFileSync(path),Buffer.from(original));
    assert.equal(fs.existsSync(path+'.tmp'),false);
    Object.assign(io,normal);
  }
});

test('removal deletes just this job and cannot be undone by a late write', async t => {
  const {api,dir,id,path,write,io} = fixture(t);
  const other = randomUUID();
  await api.writeFineLayer(dir,other,2,png(),()=>true);
  let live = true;
  const sync = io.fsync;
  io.fsync = async fd => {
    await sync(fd);
    live = false;
    api.removeFineLayers(dir,id);
  };
  await assert.rejects(write(png(),()=>live));
  await assert.rejects(write(png(),()=>false));
  api.removeFineLayers(dir,id);
  assert.equal(fs.existsSync(dirname(path)),false);
  assert.equal(await api.hasFineLayer(dir,other,2),true);
});

test('invalid paths, IDs, page numbers and linked directories cannot escape the task', async t => {
  const {api,dir,id,path,write,ready} = fixture(t);
  for (const root of ['', '/', 'files', dir+'/..',dir+'/./files',dir+'//sub',dir+'\0']) {
    assert.throws(()=>api.fineLayerPath(root,id,1));
  }
  for (const bad of ['', '../'+id, id+'/', 'a'.repeat(36), '-'.repeat(36)]) {
    assert.throws(()=>api.fineLayerPath(dir,bad,1));
    assert.throws(()=>api.removeFineLayers(dir,bad));
  }
  for (const index of [-1,1.5,Infinity,Number.MAX_SAFE_INTEGER+1,'1']) {
    assert.throws(()=>api.fineLayerPath(dir,id,index));
  }
  const outside = join(dir,'other');
  fs.mkdirSync(outside);
  fs.writeFileSync(join(outside,'2.png'),Buffer.from(png()));
  fs.symlinkSync(outside,dirname(path));
  await assert.rejects(write(png(0)));
  assert.equal(await ready(),false);
  assert.throws(()=>api.removeFineLayers(dir,id));
  assert.deepEqual(fs.readFileSync(join(outside,'2.png')),Buffer.from(png()));
});
