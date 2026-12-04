// Dependency-free PKZIP writer (STORE method, UTF-8 filenames, ZIP64 when > 4 GiB).
// Keeps entry payloads as Blob references so multi-hundred-MB media archives do not copy buffers.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc, chunk) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.length; i++) {
    c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export async function crc32OfBlob(blob) {
  if (blob.size <= 16 * 1024 * 1024 || typeof blob.stream !== "function") {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return crc32Update(0, buf);
  }
  let crc = 0;
  const reader = blob.stream().getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength) crc = crc32Update(crc, value);
  }
  return crc >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return { dosDate, dosTime };
}

function setUint64LE(view, offset, value) {
  const big = BigInt(value);
  view.setUint32(offset, Number(big & 0xffffffffn), true);
  view.setUint32(offset + 4, Number((big >> 32n) & 0xffffffffn), true);
}

const encoder = new TextEncoder();
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

export class ZipWriter {
  constructor() {
    /** @type {(Uint8Array|Blob)[]} */
    this.parts = [];
    /** @type {Array<{nameBytes: Uint8Array, crc: number, size: number, offset: number, dosTime: number, dosDate: number}>} */
    this.entries = [];
    this.offset = 0;
  }

  _pushEntry(path, payload, size, crc, mtime = new Date()) {
    const cleanPath = String(path || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");
    if (!cleanPath) throw new Error("Empty zip entry path.");
    const nameBytes = encoder.encode(cleanPath);

    const { dosDate, dosTime } = dosDateTime(mtime);
    const useZip64 = size >= MAX32;
    const extraLen = useZip64 ? 20 : 0;
    const localHeader = new Uint8Array(30 + nameBytes.length + extraLen);
    const lv = new DataView(localHeader.buffer);

    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, useZip64 ? 45 : 20, true); // Version needed (4.5 for ZIP64, 2.0 otherwise)
    lv.setUint16(6, 0x0800, true); // General purpose flag: bit 11 = UTF-8
    lv.setUint16(8, 0, true); // Compression method: 0 = STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc >>> 0, true);
    lv.setUint32(18, useZip64 ? MAX32 : size, true);
    lv.setUint32(22, useZip64 ? MAX32 : size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, extraLen, true);
    localHeader.set(nameBytes, 30);

    if (useZip64) {
      const exOffset = 30 + nameBytes.length;
      lv.setUint16(exOffset, 0x0001, true); // ZIP64 extended info tag
      lv.setUint16(exOffset + 2, 16, true);
      setUint64LE(lv, exOffset + 4, size);
      setUint64LE(lv, exOffset + 12, size);
    }

    const entryOffset = this.offset;
    this.parts.push(localHeader, payload);
    this.offset += localHeader.byteLength + size;
    this.entries.push({ nameBytes, crc, size, offset: entryOffset, dosTime, dosDate });
  }

  /** Synchronously add a string, Uint8Array, or ArrayBuffer entry. */
  addBytes(path, content, mtime = new Date()) {
    let bytes;
    if (typeof content === "string") bytes = encoder.encode(content);
    else if (content instanceof Uint8Array) bytes = content;
    else if (content instanceof ArrayBuffer) bytes = new Uint8Array(content);
    else throw new Error("Unsupported synchronous zip entry payload.");
    this._pushEntry(path, bytes, bytes.byteLength, crc32Update(0, bytes), mtime);
  }

  /**
   * Add a file (including `Blob`) to the archive using STORE.
   * @param {string} path Forward-slash relative path inside the zip.
   * @param {Blob|Uint8Array|ArrayBuffer|string} content
   * @param {Date} [mtime]
   */
  async addFile(path, content, mtime = new Date()) {
    if (typeof content === "string" || content instanceof Uint8Array || content instanceof ArrayBuffer) {
      this.addBytes(path, content, mtime);
      return;
    }
    if (content && typeof content.size === "number") {
      const crc = await crc32OfBlob(content);
      this._pushEntry(path, content, content.size, crc, mtime);
      return;
    }
    throw new Error("Unsupported zip entry payload.");
  }

  _centralDirectoryParts() {
    const centralParts = [];
    const centralOffset = this.offset;
    let centralSize = 0;

    for (const e of this.entries) {
      const needSize64 = e.size >= MAX32;
      const needOffset64 = e.offset >= MAX32;
      const z64DataLen = (needSize64 ? 16 : 0) + (needOffset64 ? 8 : 0);
      const extraLen = z64DataLen ? 4 + z64DataLen : 0;

      const cd = new Uint8Array(46 + e.nameBytes.length + extraLen);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central directory file header signature
      cv.setUint16(4, z64DataLen ? 45 : 20, true); // Version made by
      cv.setUint16(6, z64DataLen ? 45 : 20, true); // Version needed
      cv.setUint16(8, 0x0800, true); // UTF-8
      cv.setUint16(10, 0, true); // STORE
      cv.setUint16(12, e.dosTime, true);
      cv.setUint16(14, e.dosDate, true);
      cv.setUint32(16, e.crc >>> 0, true);
      cv.setUint32(20, needSize64 ? MAX32 : e.size, true);
      cv.setUint32(24, needSize64 ? MAX32 : e.size, true);
      cv.setUint16(28, e.nameBytes.length, true);
      cv.setUint16(30, extraLen, true);
      cv.setUint16(32, 0, true); // Comment length
      cv.setUint16(34, 0, true); // Disk number start
      cv.setUint16(36, 0, true); // Internal attrs
      cv.setUint32(38, 0, true); // External attrs
      cv.setUint32(42, needOffset64 ? MAX32 : e.offset, true);
      cd.set(e.nameBytes, 46);

      if (z64DataLen) {
        let pos = 46 + e.nameBytes.length;
        cv.setUint16(pos, 0x0001, true);
        cv.setUint16(pos + 2, z64DataLen, true);
        pos += 4;
        if (needSize64) {
          setUint64LE(cv, pos, e.size);
          setUint64LE(cv, pos + 8, e.size);
          pos += 16;
        }
        if (needOffset64) {
          setUint64LE(cv, pos, e.offset);
        }
      }

      centralParts.push(cd);
      centralSize += cd.byteLength;
    }

    const count = this.entries.length;
    const needZip64Eocd = count >= MAX16 || centralSize >= MAX32 || centralOffset >= MAX32;

    if (needZip64Eocd) {
      const eocd64Offset = centralOffset + centralSize;
      const eocd64 = new Uint8Array(56);
      const v64 = new DataView(eocd64.buffer);
      v64.setUint32(0, 0x06064b50, true);
      setUint64LE(v64, 4, 44);
      v64.setUint16(12, 45, true);
      v64.setUint16(14, 45, true);
      v64.setUint32(16, 0, true);
      v64.setUint32(20, 0, true);
      setUint64LE(v64, 24, count);
      setUint64LE(v64, 32, count);
      setUint64LE(v64, 40, centralSize);
      setUint64LE(v64, 48, centralOffset);

      const locator = new Uint8Array(20);
      const vl = new DataView(locator.buffer);
      vl.setUint32(0, 0x07064b50, true);
      vl.setUint32(4, 0, true);
      setUint64LE(vl, 8, eocd64Offset);
      vl.setUint32(16, 1, true);
      centralParts.push(eocd64, locator);
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, count >= MAX16 ? MAX16 : count, true);
    ev.setUint16(10, count >= MAX16 ? MAX16 : count, true);
    ev.setUint32(12, centralSize >= MAX32 ? MAX32 : centralSize, true);
    ev.setUint32(16, centralOffset >= MAX32 ? MAX32 : centralOffset, true);
    ev.setUint16(20, 0, true);
    centralParts.push(eocd);
    return centralParts;
  }

  /** Finalize central directory and return a `Blob` (`application/zip`). */
  toBlob() {
    return new Blob([...this.parts, ...this._centralDirectoryParts()], { type: "application/zip" });
  }

  /** Synchronously finalize as `Uint8Array` (when all added entries were byte buffers/strings). */
  toUint8Array() {
    const all = [...this.parts, ...this._centralDirectoryParts()];
    const total = all.reduce((sum, p) => sum + p.byteLength, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of all) {
      out.set(p, pos);
      pos += p.byteLength;
    }
    return out;
  }
}
