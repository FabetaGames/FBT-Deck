// Descoberta e leitura de plugins no formato .sdPlugin (Elgato e compatíveis).
'use strict';
const fs = require('fs');
const path = require('path');

function readJSON(file) {
  let t = fs.readFileSync(file, 'utf8');
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1); // remove BOM
  return JSON.parse(t);
}

function expandPath(p) {
  return p
    .replace(/%([^%]+)%/g, (_, v) => process.env[v] || '')
    .replace(/^~(?=$|[\\/])/, require('os').homedir());
}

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
      if (!e.isDirectory() || !/\.sdPlugin$/i.test(e.name)) continue;
      if (only && !only.has(e.name.toLowerCase())) continue;
      const dir = path.join(base, e.name);
      let manifest;
      try { manifest = readJSON(path.join(dir, 'manifest.json')); } catch (err) {
        log(`manifest inválido em ${dir}: ${err.message}`);
        continue;
      }
      const uuid = manifest.UUID || e.name.replace(/\.sdPlugin$/i, '');
      if (plugins.some((p) => p.uuid === uuid)) continue; // a primeira pasta tem prioridade
      const plugin = { idx: plugins.length, uuid, dir, manifest, name: manifest.Name || uuid, actions: [], builtin: uuid === 'fbtdeck.builtin' };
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

module.exports = { scanPlugins, resolveCode, resolveImage, safeJoin, readJSON, expandPath };
