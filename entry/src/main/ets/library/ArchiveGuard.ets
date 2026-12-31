// Validate both ZIP name fields before giving a file to the system extractor.
const MAX_ENTRIES: number = 6000;
const MAX_BOOK_BYTES: number = 1536 * 1024 * 1024;
type ReadBlock = (offset: number, size: number) => DataView;

function unsafeEntry(): Error {
  return new Error('压缩包损坏、加密、超出限制或含不安全路径');
}

function checkName(bytes: DataView): void {
  let segment = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    const c = bytes.getUint8(i);
    if (c < 32 || c === 92 || c === 58) { throw unsafeEntry(); }
    if (c === 47) {
      if (!segment || segment === '.' || segment === '..') { throw unsafeEntry(); }
      segment = '';
    } else { segment += String.fromCharCode(c); }
  }
  if (segment === '.' || segment === '..') { throw unsafeEntry(); }
}

export function checkBookZip(size: number, read: ReadBlock): void {
  if (size < 22 || size > MAX_BOOK_BYTES) { throw unsafeEntry(); }
  const length = Math.min(size, 65557);
  const tail = read(size - length, length);
  let end = length - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + tail.getUint16(end + 20, true) !== length)) { end--; }
  if (end < 0 || tail.getUint32(end + 4, true) !== 0) { throw unsafeEntry(); }
  const count = tail.getUint16(end + 10, true);
  const directory = tail.getUint32(end + 16, true);
  const boundary = size - length + end;
  if (!count || count > MAX_ENTRIES || tail.getUint16(end + 8, true) !== count ||
    directory + tail.getUint32(end + 12, true) !== boundary) { throw unsafeEntry(); }
  let offset = directory;
  let total = 0;
  for (let n = 0; n < count; n++) {
    const entry = read(offset, 46);
    const compressed = entry.getUint32(20, true);
    const expanded = entry.getUint32(24, true);
    const nameLength = entry.getUint16(28, true);
    const location = entry.getUint32(42, true);
    const flags = entry.getUint16(8, true);
    const method = entry.getUint16(10, true);
    const mode = entry.getUint16(40, true) & 0xf000;
    total += expanded;
    if (entry.getUint32(0, true) !== 0x02014b50 || !nameLength || nameLength > 1024 ||
      (flags & 1) || (method !== 0 && method !== 8) || total > MAX_BOOK_BYTES ||
      expanded > 128 * 1024 * 1024 || expanded > compressed * 300 + 1024 * 1024 ||
      (mode !== 0 && mode !== 0x4000 && mode !== 0x8000)) { throw unsafeEntry(); }
    const name = read(offset + 46, nameLength);
    checkName(name);
    const local = read(location, 30);
    if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(6, true) !== flags ||
      local.getUint16(8, true) !== method || local.getUint16(26, true) !== nameLength ||
      location + 30 + nameLength + local.getUint16(28, true) + compressed > directory ||
      (!(flags & 8) && local.getUint32(22, true) !== expanded)) { throw unsafeEntry(); }
    const localName = read(location + 30, nameLength);
    for (let i = 0; i < nameLength; i++) {
      if (name.getUint8(i) !== localName.getUint8(i)) { throw unsafeEntry(); }
    }
    offset += 46 + nameLength + entry.getUint16(30, true) + entry.getUint16(32, true);
  }
  if (offset !== boundary) { throw unsafeEntry(); }
}

export function naturalPageOrder(left: string, right: string): number {
  const a = left.toLowerCase().match(/\d+|\D+/g) || [];
  const b = right.toLowerCase().match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) { continue; }
    if (/^\d+$/.test(a[i]) && /^\d+$/.test(b[i])) {
      const delta = Number(a[i]) - Number(b[i]);
      if (delta) { return delta; }
    } else { return a[i] < b[i] ? -1 : 1; }
  }
  return a.length - b.length || left.localeCompare(right);
}
