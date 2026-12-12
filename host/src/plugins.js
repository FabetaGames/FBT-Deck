// Descoberta e leitura de plugins no formato .sdPlugin (Elgato e compatíveis).
'use strict';
const fs = require('fs');
const path = require('path');

function readJSON(file) {
  let t = fs.readFileSync(file, 'utf8');
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1); // remove BOM
  return JSON.parse(t);
}

// Lê o manifest.json e diz se dá para usar:
//  ok        → JSON válido com ações
//  noactions → JSON válido, mas sem botões (ex.: Icon Library da Elgato)
//  protected → criptografado pela loja do fabricante (ex.: "ELGATO\x01..." da Elgato Marketplace);
//              só o programa original consegue abrir. O FBT Deck não tenta quebrar essa proteção.
//  invalid   → texto com erro de JSON
//  missing   → pasta sem manifest.json (sobras de desinstalação, por exemplo)
function inspectManifestBuffer(buf) {
  if (!buf) return { status: 'missing' };
  let t = buf.toString('utf8');
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  try {
    const m = JSON.parse(t);
    if (!m || typeof m !== 'object' || Array.isArray(m)) return { status: 'invalid', error: 'manifest não é um objeto JSON' };
    const has = Array.isArray(m.Actions) && m.Actions.some((a) => a && a.UUID);
    return { status: has ? 'ok' : 'noactions', manifest: m };
  } catch (err) {
    // Assinatura em maiúsculas seguida de bytes binários: formato fechado de uma loja (ELGATO, etc.).
    const head = buf.subarray(0, 32).toString('latin1');
    const magic = /^([A-Z][A-Z0-9_]{2,15})[\x00-\x1f\x7f-\xff]/.exec(head);
    const sample = buf.subarray(0, 1024);
    let bin = 0;
    for (const b of sample) if (b === 0 || (b < 32 && b !== 9 && b !== 10 && b !== 13)) bin++;
    if (magic || bin > sample.length * 0.02) {
      const w = magic ? magic[1] : '';
      return { status: 'protected', by: w ? w[0] + w.slice(1).toLowerCase() : '' };
    }
    return { status: 'invalid', error: err.message };
  }
}
function inspectManifest(dir) {
  let buf = null;
  try { buf = fs.readFileSync(path.join(dir, 'manifest.json')); } catch {}
  if (!buf) {
    // Plugin do Touch Portal: entry.tp no lugar do manifest.json.
    let tp = null;
    try { tp = fs.readFileSync(path.join(dir, 'entry.tp')); } catch {}
    if (tp) return inspectEntryBuffer(tp, dir);
  }
  return inspectManifestBuffer(buf);
}
function inspectEntryBuffer(buf, dir) {
  let t = buf.toString('utf8');
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  let e;
  try { e = JSON.parse(t); } catch (err) { return { status: 'invalid', error: `entry.tp: ${err.message}`, format: 'tp' }; }
  if (!e || typeof e !== 'object' || !e.id) return { status: 'invalid', error: 'entry.tp sem "id"', format: 'tp' };
  const m = require('./touchportal').tpManifest(e, dir);
  return { status: m.Actions.length ? 'ok' : 'noactions', manifest: m, format: 'tp' };
}
// Pasta de plugin: "algo.sdPlugin" (Elgato/Mirabox) ou qualquer pasta com entry.tp (Touch Portal).
function isPluginFolder(base, name) {
  if (/\.sdPlugin$/i.test(name)) return true;
  if (/\.ulanziPlugin$/i.test(name) || name.startsWith('.')) return false;
  try { return fs.statSync(path.join(base, name, 'entry.tp')).isFile(); } catch { return false; }
}
// Texto explicando por que um plugin não funciona no FBT Deck (null se funciona).
function statusText(info, vendor) {
  switch (info.status) {
    case 'protected': return `Protegido ${(info.by || vendor) ? 'pela ' + (info.by || vendor) : 'pelo fabricante'}: o manifest vem criptografado e só funciona no programa original.`;
    case 'noactions': return 'Não tem botões (é uma ferramenta do programa original).';
    case 'invalid': return `manifest.json com erro: ${info.error}`;
    case 'missing': return 'Pasta sem manifest.json (sobra de um plugin desinstalado).';
    default: return null;
  }
}

function expandPath(p) {
  return p
    .replace(/%([^%]+)%/g, (_, v) => process.env[v] || '')
    .replace(/^~(?=$|[\\/])/, require('os').homedir());
}

const warned = new Set();
function scanPlugins(dirs, log) {
  const plugins = [];
  const actions = new Map();
  for (const raw of dirs) {
    // Cada item é uma pasta (todos os plugins dela) ou { path, only: [pastas .sdPlugin escolhidas] }.
    const base = path.resolve(expandPath(typeof raw === 'string' ? raw : raw.path));
    const only = typeof raw === 'string' ? null : new Set((raw.only || []).map((f) => f.toLowerCase()));
    let entries;
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || !isPluginFolder(base, e.name)) continue;
      if (only && !only.has(e.name.toLowerCase())) continue;
      const dir = path.join(base, e.name);
      const info = inspectManifest(dir);
      if (info.status !== 'ok' && info.status !== 'noactions') {
        // Avisa uma vez só por pasta (a lista é relida a cada mudança).
        if (!warned.has(dir)) { warned.add(dir); log(`${e.name}: ${statusText(info)}`); }
        continue;
      }
      const manifest = info.manifest;
      const uuid = manifest.UUID || e.name.replace(/\.sdPlugin$/i, '');
      if (plugins.some((p) => p.uuid === uuid)) continue; // a primeira pasta tem prioridade
      const plugin = { idx: plugins.length, uuid, dir, manifest, tp: !!manifest.__tp, name: (typeof manifest.Name === 'string' && manifest.Name.trim()) || uuid, actions: [], builtin: uuid === 'fbtdeck.builtin' };
      for (const a of manifest.Actions || []) {
        if (!a.UUID) continue;
        const states = Array.isArray(a.States) && a.States.length ? a.States : [{}];
        const act = { uuid: a.UUID, name: a.Name || a.UUID, plugin, def: a, states };
        plugin.actions.push(act);
        actions.set(a.UUID, act);
      }
      plugins.push(plugin);
    }
  }
  return { plugins, actions };
}

// Qual arquivo executar e de que jeito (node, html ou executável nativo).
function resolveCode(p) {
  const m = p.manifest;
  if (m.__tp) return { kind: 'tp' }; // roda pela ponte do Touch Portal (touchportal.js)
  const plat = process.platform;
  const rel =
    (plat === 'win32' && m.CodePathWin) ||
    (plat === 'darwin' && m.CodePathMac) ||
    m.CodePath || m.CodePathWin || m.CodePathMac;
  if (!rel) return null;
  const file = path.join(p.dir, rel);
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.html' || ext === '.htm') return { kind: 'html', file, rel };
  if (['.js', '.mjs', '.cjs'].includes(ext) || m.Nodejs) return { kind: 'node', file, rel };
  if (ext === '.exe' && plat !== 'win32') return { kind: 'unsupported', file, rel, reason: 'executável só para Windows' };
  return { kind: 'exe', file, rel };
}

// As imagens do manifest vêm sem extensão; procura a melhor versão disponível.
const IMG_SUFFIX = ['@2x.png', '.png', '.svg', '@2x.gif', '.gif', '.jpg', '.jpeg', '.webp'];
const imgCache = new Map();
function resolveImage(p, rel) {
  if (!rel) return null;
  const ck = p.dir + '|' + rel;
  if (imgCache.has(ck)) return imgCache.get(ck);
  let found = null;
  const base = path.join(p.dir, rel);
  if (path.extname(rel) && fs.existsSync(base)) found = rel;
  else for (const s of IMG_SUFFIX) if (fs.existsSync(base + s)) { found = rel + s; break; }
  imgCache.set(ck, found);
  return found;
}

// Só deixa servir arquivos de dentro da pasta do plugin.
function safeJoin(root, rel) {
  const full = path.resolve(root, '.' + path.sep + rel);
  const r = path.resolve(root) + path.sep;
  return full.startsWith(r) ? full : null;
}

module.exports = { isPluginFolder, inspectEntryBuffer, inspectManifest, inspectManifestBuffer, statusText, scanPlugins, resolveCode, resolveImage, safeJoin, readJSON, expandPath };
