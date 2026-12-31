import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { FineJob, FineReply } from './FinePlan';

const REPLY_FILE = /^[a-f0-9-]{36}\.[A-Za-z0-9_-]{1,128}\.(output_text|refusal|artifact|overview|overview_refusal)\.reply$/i;

function replyPath(root: string, id: string, requestId: string, kind: string): string {
  const name = id + '.' + requestId + '.' + kind + '.reply';
  if (!root || !REPLY_FILE.test(name)) throw new Error('原始回复编号无效');
  return root + '/' + name;
}

// The request ID survives restarts and idempotent GETs. A new paid submission
// has a different ID, so it never overwrites the previous attempt's reply.
export async function storeFineReply(root: string, job: FineJob, requestId: string, kind: string,
  text: string, current: () => boolean): Promise<void> {
  const path = replyPath(root, job.id, requestId, kind);
  const temp = path + '.tmp';
  try {
    // Encode as a JSON string, not as parsed model JSON. This also preserves
    // malformed replies, whitespace, embedded nulls and literal escape sequences.
    const bytes = new util.TextEncoder().encodeInto(JSON.stringify(text));
    const file = await fileIo.open(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY |
      fileIo.OpenMode.TRUNC | fileIo.OpenMode.NOFOLLOW);
    try {
      const written = await fileIo.write(file.fd, bytes.buffer as ArrayBuffer, { length: bytes.byteLength });
      if (written !== bytes.byteLength) throw new Error();
      await fileIo.fsync(file.fd);
    } finally {
      await fileIo.close(file);
    }
    if (!current()) throw new Error();
    fileIo.renameSync(temp, path);
    const rows: FineReply[] = job.replies ?? [];
    const old = rows.find((row: FineReply) => row.requestId === requestId && row.kind === kind);
    if (old) old.length = text.length;
    else rows.unshift({ requestId, kind, created: Date.now(), length: text.length });
    job.replies = rows;
  } catch (_) {
    try { fileIo.unlinkSync(temp); } catch (_) {}
    throw new Error('原始回复保存失败，已保留云端任务。请检查存储空间后重新读取');
  }
}

export async function loadFineReply(root: string, id: string, reply: FineReply): Promise<string> {
  try {
    const path = replyPath(root, id, reply.requestId, reply.kind);
    const stat = await fileIo.lstat(path);
    if (!stat.isFile() || stat.size < 2 || stat.size > 6 * reply.length + 2) throw new Error();
    const value = JSON.parse(await fileIo.readText(path, { length: stat.size })) as string;
    if (typeof value !== 'string' || value.length !== reply.length) throw new Error();
    return value;
  } catch (_) {
    throw new Error('无法读取本机保存的原始回复，文件可能已损坏或移除');
  }
}

// Include unindexed files left by an interrupted write. Never use a model
// response, title or an arbitrary saved path to select files for deletion.
export function removeFineReplies(root: string, id: string): void {
  for (const name of fileIo.listFileSync(root)) {
    if (!name.startsWith(id + '.')) continue;
    const finalName = name.endsWith('.tmp') ? name.slice(0, -4) : name;
    if (REPLY_FILE.test(finalName)) fileIo.unlinkSync(root + '/' + name);
  }
}
