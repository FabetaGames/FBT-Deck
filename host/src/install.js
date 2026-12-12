// Instala um plugin baixado (.streamDeckPlugin, .zip...) na pasta de plugins do FBT Deck.
// Esses arquivos são zips comuns com a pasta "algo.sdPlugin" dentro. O leitor de zip é próprio
// (só usa o zlib do Node) e recusa caminhos que saiam da pasta, zips com senha e zips gigantes.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { inspectManifestBuffer, inspectEntryBuffer, statusText } = require('./plugins');

const MAX_TOTAL = 1024 * 1024 * 1024; // 1 GB descompactado
const MAX_FILES = 50000;

class InstallError extends Error {
  constructor(msg, code) { super(msg); this.code = code; }
}

// Nome de arquivo do zip → partes seguras ("a/b/c"), ou null se tentar sair da pasta.
function cleanName(raw) {
  const n = raw.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return null;
  const parts = n.split('/').filter((x) => x !== '' && x !== '.');
  if (parts.some((x) => x === '..' || /[\x00-\x1f<>:"|?*]/.test(x))) return null;
  return parts;
}

function readZip(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw new InstallError('Isso não é um plugin: o arquivo precisa ser .streamDeckPlugin ou .zip.', 'notzip');
  }
  // Fim do diretório central: procura de trás para frente (pode haver comentário no fim).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new InstallError('Arquivo .zip incompleto ou corrompido.', 'corrupt');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOff = buf.readUInt32LE(eocd + 16);
  // ZIP64 (usado pela ferramenta oficial "streamdeck pack"): os números de verdade ficam
  // no registro ZIP64 logo antes do fim do diretório.
  const loc = eocd - 20;
  if (loc >= 0 && buf.readUInt32LE(loc) === 0x07064b50) {
    const z64 = Number(buf.readBigUInt64LE(loc + 8));
    if (z64 + 56 <= buf.length && buf.readUInt32LE(z64) === 0x06064b50) {
      count = Number(buf.readBigUInt64LE(z64 + 32));
      cdOff = Number(buf.readBigUInt64LE(z64 + 48));
    }
  }
  if (count === 0xffff || cdOff === 0xffffffff) throw new InstallError('Arquivo .zip corrompido.', 'corrupt');
  if (count > MAX_FILES) throw new InstallError('O arquivo tem arquivos demais.', 'big');

  const entries = [];
  let off = cdOff, total = 0;
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new InstallError('Arquivo .zip corrompido.', 'corrupt');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    let csize = buf.readUInt32LE(off + 20);
    let usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const attr = buf.readUInt32LE(off + 38);
    let local = buf.readUInt32LE(off + 42);
    const rawName = buf.subarray(off + 46, off + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    if (usize === 0xffffffff || csize === 0xffffffff || local === 0xffffffff) {
      // Campo extra ZIP64 (id 1): traz, nesta ordem, só os tamanhos que não couberam em 32 bits.
      let x = off + 46 + nlen;
      const xend = x + xlen;
      while (x + 4 <= xend) {
        const id = buf.readUInt16LE(x), sz = buf.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          const next = () => { const v = q + 8 <= x + 4 + sz ? Number(buf.readBigUInt64LE(q)) : null; q += 8; return v; };
          if (usize === 0xffffffff) usize = next();
          if (csize === 0xffffffff) csize = next();
          if (local === 0xffffffff) local = next();
          break;
        }
        x += 4 + sz;
      }
      if (usize == null || csize == null || local == null) throw new InstallError('Arquivo .zip corrompido.', 'corrupt');
    }
    off += 46 + nlen + xlen + clen;
    if (flags & 1) throw new InstallError('O arquivo .zip tem senha.', 'encrypted');
    const isDir = rawName.endsWith('/') || rawName.endsWith('\\');
    if (((attr >>> 16) & 0o170000) === 0o120000) continue; // atalhos (symlinks) são ignorados
    const parts = cleanName(rawName);
    if (!parts) throw new InstallError(`Caminho perigoso dentro do arquivo: ${rawName}`, 'unsafe');
    if (!parts.length) continue;
    total += usize;
    if (total > MAX_TOTAL) throw new InstallError('O plugin descompactado passaria de 1 GB.', 'big');
    entries.push({ parts, isDir, method, csize, usize, local });
  }
  return { entries, data: (e) => entryData(buf, e) };
}

function entryData(buf, e) {
  if (e.local + 30 > buf.length || buf.readUInt32LE(e.local) !== 0x04034b50) throw new InstallError('Arquivo .zip corrompido.', 'corrupt');
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const raw = buf.subarray(start, start + e.csize);
  if (raw.length !== e.csize) throw new InstallError('Arquivo .zip incompleto.', 'corrupt');
  let out;
  if (e.method === 0) out = raw;
  else if (e.method === 8) {
    try { out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(e.usize, 1) }); } catch { throw new InstallError('Arquivo .zip corrompido.', 'corrupt'); }
  } else throw new InstallError(`Compressão não suportada no .zip (método ${e.method}).`, 'method');
  if (out.length !== e.usize) throw new InstallError('Arquivo .zip corrompido.', 'corrupt');
  return out;
}

// Acha a pasta do plugin dentro do zip: a do manifest.json (ou entry.tp, do Touch Portal)
// mais perto da raiz.
function findRoot(entries) {
  let best = null;
  for (const e of entries) {
    const n = e.parts[e.parts.length - 1].toLowerCase();
    if (e.isDir || (n !== 'manifest.json' && n !== 'entry.tp')) continue;
    const dirParts = e.parts.slice(0, -1);
    if (dirParts.some((p) => p === '__MACOSX')) continue;
    const tp = n === 'entry.tp';
    // Na mesma pasta, manifest.json ganha do entry.tp.
    if (!best || dirParts.length < best.dirParts.length || (dirParts.length === best.dirParts.length && best.tp && !tp)) best = { dirParts, entry: e, tp };
  }
  return best;
}
// Lê o manifest (ou o entry.tp) da pasta do plugin dentro do zip.
function inspectRoot(zip, root) {
  const dirName = root.dirParts[root.dirParts.length - 1] || 'plugin';
  return root.tp ? inspectEntryBuffer(zip.data(root.entry), dirName) : inspectManifestBuffer(zip.data(root.entry));
}

// Instala o zip em `dest`. Se já existir um plugin com a mesma pasta, ele é atualizado
// (`stop` é chamado antes, para soltar os arquivos).
async function installPlugin(buf, dest, { stop } = {}) {
  const zip = readZip(buf);
  const root = findRoot(zip.entries);
  if (!root) throw new InstallError('Não achei o manifest.json (nem o entry.tp do Touch Portal) dentro do arquivo: isso não parece um plugin.', 'nomanifest');
  const top = root.dirParts[root.dirParts.length - 1] || '';
  if (/\.ulanziPlugin$/i.test(top)) throw new InstallError('Plugins no formato Ulanzi ainda não são suportados.', 'ulanzi');

  const info = inspectRoot(zip, root);
  if (info.status !== 'ok') {
    throw new InstallError(info.status === 'protected'
      ? `Este plugin é protegido ${info.by ? 'pela ' + info.by : 'pelo fabricante'}: o manifest vem criptografado e só funciona no programa original. Nada foi instalado.`
      : `${statusText(info)} Nada foi instalado.`, info.status);
  }
  const m = info.manifest;
  let folder;
  if (/\.sdPlugin$/i.test(top)) folder = top;
  else if (root.tp && top && !/^\.+$/.test(top)) folder = top; // Touch Portal: a pasta do .tpp mantém o nome
  else {
    const id = String(m.UUID || '');
    if (!/^[\w.-]+$/.test(id) || /^\.+$/.test(id)) throw new InstallError('O manifest não tem um UUID válido.', 'nouuid');
    folder = root.tp ? id : `${id}.sdPlugin`;
  }
  if (folder !== path.basename(folder) || !cleanName(folder)) throw new InstallError('Nome de pasta inválido.', 'unsafe');

  await fs.promises.mkdir(dest, { recursive: true });
  const tmp = path.join(dest, `.instalando-${crypto.randomBytes(6).toString('hex')}`);
  const prefix = root.dirParts.length;
  try {
    await fs.promises.mkdir(tmp);
    for (const e of zip.entries) {
      if (e.parts.length <= prefix || root.dirParts.some((p, i) => e.parts[i] !== p)) continue; // fora da pasta do plugin
      const rel = e.parts.slice(prefix);
      const out = path.join(tmp, ...rel);
      if (!out.startsWith(tmp + path.sep)) throw new InstallError('Caminho perigoso dentro do arquivo.', 'unsafe');
      if (e.isDir) { await fs.promises.mkdir(out, { recursive: true }); continue; }
      await fs.promises.mkdir(path.dirname(out), { recursive: true });
      await fs.promises.writeFile(out, zip.data(e));
    }
    const final = path.join(dest, folder);
    const updated = fs.existsSync(final);
    if (updated) {
      if (stop) await stop(m.UUID || folder.replace(/\.sdPlugin$/i, ''));
      await fs.promises.rm(final, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
    await fs.promises.rename(tmp, final);
    return { folder, uuid: m.UUID || folder.replace(/\.sdPlugin$/i, ''), name: m.Name || folder, version: m.Version || '', actions: m.Actions.length, updated };
  } catch (e) {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

module.exports = { installPlugin, readZip, findRoot, inspectRoot, InstallError };
