// Procura pastas de plugins de outros softwares de Stream Deck (Elgato, Mirabox,
// Ulanzi, AJAZZ...) para o FBT Deck usar direto ou copiar para a pasta dele.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PLUGIN_RE = /\.(sdPlugin|ulanziPlugin)$/i;
const MAX_DEPTH = 4;
const MAX_DIRS = 40000;
// Pastas grandes que nunca têm plugins de Stream Deck: pular deixa a busca rápida.
const SKIP = new Set([
  'node_modules', 'microsoft', 'packages', 'google', 'mozilla', 'temp', 'tmp', 'npm-cache', 'npm',
  'code', 'cache', 'caches', 'crashdumps', 'nvidia', 'nvidia corporation', 'steam', 'discord', 'spotify',
  'adobe', 'jetbrains', 'docker', 'pip', 'yarn', 'pnpm', '.git', 'logs', 'webcache', 'gpucache',
  'service worker', 'indexeddb', 'code cache', 'blob_storage', 'opera software', 'bravesoftware',
]);

function scanRoots() {
  if (process.env.FBTDECK_SCAN_ROOTS) return process.env.FBTDECK_SCAN_ROOTS.split(path.delimiter).filter(Boolean);
  const home = os.homedir();
  if (process.platform === 'win32') {
    return [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.ProgramData].filter(Boolean);
  }
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Application Support')];
  return [path.join(home, '.config'), path.join(home, '.local', 'share')];
}

function vendorOf(p) {
  if (/elgato/i.test(p)) return 'Elgato Stream Deck';
  if (/ulanzi/i.test(p)) return 'Ulanzi Studio';
  if (/ajazz/i.test(p)) return 'AJAZZ';
  if (/hotspot|streamdock|stream dock|mirabox|vsd/i.test(p)) return 'Mirabox Stream Dock';
  return 'Outro software';
}

// Busca em largura, limitada em profundidade e em número de pastas.
async function findPluginFolders({ exclude = [] } = {}) {
  const ex = exclude.map((e) => path.resolve(e).toLowerCase());
  const found = [];
  let visited = 0;
  let queue = scanRoots().map((r) => ({ dir: r, depth: 0 }));
  while (queue.length && visited < MAX_DIRS) {
    const next = [];
    for (const { dir, depth } of queue) {
      if (visited++ >= MAX_DIRS) break;
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      let sd = 0, ulanzi = 0;
      const subdirs = [];
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (/\.sdPlugin$/i.test(e.name)) sd++;
        else if (/\.ulanziPlugin$/i.test(e.name)) ulanzi++;
        else if (!SKIP.has(e.name.toLowerCase()) && !e.name.startsWith('.')) subdirs.push(e.name);
      }
      if (sd || ulanzi) {
        const full = path.resolve(dir);
        if (!ex.includes(full.toLowerCase())) found.push({ path: full, vendor: vendorOf(full), sd, ulanzi });
        continue; // não desce dentro de uma pasta de plugins
      }
      if (depth < MAX_DEPTH) for (const s of subdirs) next.push({ dir: path.join(dir, s), depth: depth + 1 });
    }
    queue = next;
  }
  return found;
}

// Conta de novo os plugins de uma pasta já conhecida.
function countPlugins(dir) {
  let sd = 0, ulanzi = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      if (/\.sdPlugin$/i.test(e.name)) sd++;
      else if (/\.ulanziPlugin$/i.test(e.name)) ulanzi++;
    }
  } catch { return null; }
  return { sd, ulanzi };
}

// Copia os plugins .sdPlugin que ainda não existem no destino.
async function copyPlugins(src, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  let copied = 0, skipped = 0;
  for (const e of await fs.promises.readdir(src, { withFileTypes: true })) {
    if (!e.isDirectory() || !/\.sdPlugin$/i.test(e.name)) continue;
    const to = path.join(dest, e.name);
    if (fs.existsSync(to)) { skipped++; continue; }
    await fs.promises.cp(path.join(src, e.name), to, { recursive: true, errorOnExist: false, force: false });
    copied++;
  }
  return { copied, skipped };
}

// Softwares de Stream Deck abertos agora (os plugins rodariam duas vezes).
function runningVendors() {
  return new Promise((resolve) => {
    const done = (out) => {
      const names = [];
      if (/\bstreamdeck(\.exe)?\b/i.test(out) || /Stream Deck\.app|StreamDeck\b/.test(out)) names.push('Elgato Stream Deck');
      if (/stream ?dock|vsd ?craft/i.test(out)) names.push('Mirabox Stream Dock');
      if (/ulanzi/i.test(out)) names.push('Ulanzi Studio');
      if (/ajazz/i.test(out)) names.push('AJAZZ');
      resolve(names);
    };
    const [cmd, args] = process.platform === 'win32' ? ['tasklist', ['/fo', 'csv', '/nh']] : ['ps', ['-A', '-o', 'comm=']];
    execFile(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => done(err ? '' : String(out)));
  });
}

module.exports = { findPluginFolders, countPlugins, copyPlugins, runningVendors, vendorOf, PLUGIN_RE };
