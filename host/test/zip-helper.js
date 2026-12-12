'use strict';
const zlib = require('zlib');
// --- zip mínimo para os testes ---
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
// zip64: true imita o "streamdeck pack" da Elgato (tamanhos no campo extra ZIP64 e fim ZIP64).
function makeZip(files, { flags = 0, zip64 = false } = {}) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const F = 0xffffffff;
    const lx = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (zip64) { lx.writeUInt16LE(1, 0); lx.writeUInt16LE(16, 2); lx.writeBigUInt64LE(BigInt(data.length), 4); lx.writeBigUInt64LE(BigInt(comp.length), 12); }
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(zip64 ? 45 : 20, 4); lh.writeUInt16LE(flags | 0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(zip64 ? F : comp.length, 18); lh.writeUInt32LE(zip64 ? F : data.length, 22); lh.writeUInt16LE(n.length, 26); lh.writeUInt16LE(lx.length, 28);
    const cx = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (zip64) { cx.writeUInt16LE(1, 0); cx.writeUInt16LE(24, 2); cx.writeBigUInt64LE(BigInt(data.length), 4); cx.writeBigUInt64LE(BigInt(comp.length), 12); cx.writeBigUInt64LE(BigInt(off), 20); }
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(45, 4); ch.writeUInt16LE(zip64 ? 45 : 20, 6); ch.writeUInt16LE(flags | 0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(zip64 ? F : comp.length, 20); ch.writeUInt32LE(zip64 ? F : data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt16LE(cx.length, 30);
    ch.writeUInt32LE(zip64 ? F : off, 42);
    locals.push(lh, n, lx, comp); centrals.push(ch, n, cx);
    off += 30 + n.length + lx.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const count = Object.keys(files).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(zip64 ? 0xffff : count, 8); end.writeUInt16LE(zip64 ? 0xffff : count, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12); end.writeUInt32LE(zip64 ? 0xffffffff : off, 16);
  if (!zip64) return Buffer.concat([...locals, cd, end]);
  const z = Buffer.alloc(56);
  z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14);
  z.writeBigUInt64LE(BigInt(count), 24); z.writeBigUInt64LE(BigInt(count), 32); z.writeBigUInt64LE(BigInt(cd.length), 40); z.writeBigUInt64LE(BigInt(off), 48);
  const l = Buffer.alloc(20);
  l.writeUInt32LE(0x07064b50, 0); l.writeBigUInt64LE(BigInt(off + cd.length), 8); l.writeUInt32LE(1, 16);
  return Buffer.concat([...locals, cd, z, l, end]);
}
module.exports = { makeZip };
