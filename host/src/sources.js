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
  if (/touch ?portal/i.test(p)) return 'Touch Portal';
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
  // Touch Portal: as pastas dos plugins não têm sufixo, então procura no lugar conhecido.
  for (const root of scanRoots()) {
    const tpDir = path.resolve(root, 'TouchPortal', 'plugins');
    if (ex.includes(tpDir.toLowerCase()) || found.some((f) => f.path.toLowerCase() === tpDir.toLowerCase())) continue;
    const c = countPlugins(tpDir);
    if (c && c.sd) found.push({ path: tpDir, vendor: 'Touch Portal', sd: c.sd, ulanzi: 0 });
  }
  return found;
}

// Conta de novo os plugins de uma pasta já conhecida.
function countPlugins(dir) {
  let sd = 0, ulanzi = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      if (/\.ulanziPlugin$/i.test(e.name)) ulanzi++;
      else if (require('./plugins').isPluginFolder(dir, e.name)) sd++;
    }
  } catch { return null; }
  return { sd, ulanzi };
}

// Copia os plugins .sdPlugin que ainda não existem no destino.
async function copyPlugins(src, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  let copied = 0, skipped = 0;
  for (const e of await fs.promises.readdir(src, { withFileTypes: true })) {
    if (!e.isDirectory() || !require('./plugins').isPluginFolder(src, e.name)) continue;
    // Protegidos, sem manifest ou sem botões não funcionam no FBT Deck: não adianta copiar.
    if (require('./plugins').inspectManifest(path.join(src, e.name)).status !== 'ok') { skipped++; continue; }
    const to = path.join(dest, e.name);
    if (fs.existsSync(to)) { skipped++; continue; }
    await fs.promises.cp(path.join(src, e.name), to, { recursive: true, errorOnExist: false, force: false });
    copied++;
  }
  return { copied, skipped };
}

// Lista os plugins de uma pasta (nome, versão, ícone pequeno embutido).
const ICON_MIME = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
function pluginIcon(dir, rel) {
  if (!rel) return null;
  const { resolveImage } = require('./plugins');
  const found = resolveImage({ dir }, rel);
  if (!found) return null;
  try {
    const file = path.join(dir, found);
    if (fs.statSync(file).size > 64 * 1024) return null;
    return `data:${ICON_MIME[path.extname(file).toLowerCase()] || 'image/png'};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch { return null; }
}
// Nome para mostrar quando o manifest não pode ser lido: tenta o en.json (traduções da Elgato
// costumam ter "Name") e, se não tiver, usa a última parte do UUID ("com.elgato.volume-controller" → "Volume Controller").
const GENERIC = new Set(['com', 'br', 'net', 'org', 'io', 'deck', 'streamdeck', 'streamdock', 'sdplugin', 'plugin']);
function fallbackName(full, id) {
  try {
    const { readJSON } = require('./plugins');
    const n = readJSON(path.join(full, 'en.json')).Name;
    if (typeof n === 'string' && n.trim()) return n.trim();
  } catch {}
  return prettyId(id);
}
function prettyId(id) {
  const parts = id.split('.').filter((x) => x && !GENERIC.has(x.toLowerCase()));
  const w = (parts.length ? parts[parts.length - 1] : id).replace(/[-_]+/g, ' ');
  return w.replace(/\b\w/g, (c) => c.toUpperCase());
}
function listPluginsIn(dir) {
  const { inspectManifest, statusText } = require('./plugins');
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const isTp = !PLUGIN_RE.test(e.name) && require('./plugins').isPluginFolder(dir, e.name);
    if (!PLUGIN_RE.test(e.name) && !isTp) continue;
    const full = path.join(dir, e.name);
    // 'sd' = formato que o FBT Deck roda (Elgato/Mirabox e Touch Portal); 'ulanzi' ainda não.
    const kind = /\.ulanziPlugin$/i.test(e.name) ? 'ulanzi' : 'sd';
    const info = inspectManifest(full);
    const m = info.manifest || {};
    const id = e.name.replace(PLUGIN_RE, '');
    const act0 = (m.Actions || [])[0] || {};
    out.push({
      folder: e.name, kind, format: info.format === 'tp' ? 'tp' : undefined,
      uuid: m.UUID || id,
      name: (typeof m.Name === 'string' && m.Name.trim()) || fallbackName(full, id),
      version: m.Version || '',
      author: m.Author || '',
      actions: (m.Actions || []).length,
      icon: pluginIcon(full, m.Icon) || pluginIcon(full, act0.Icon),
      // ok | noactions | protected | invalid | missing (ver inspectManifest)
      status: info.status,
      protectedBy: info.status === 'protected' ? (info.by || vendorOf(dir)) : undefined,
      problem: statusText(info, vendorOf(dir)) || undefined,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Copia UM plugin (pasta .sdPlugin) para o destino. Recusa nomes fora da pasta de origem.
async function copyOnePlugin(src, folder, dest) {
  if (folder !== path.basename(folder) || folder.startsWith('.') || !require('./plugins').isPluginFolder(src, folder)) throw new Error('plugin não encontrado');
  const from = path.join(src, folder);
  const { inspectManifest, statusText } = require('./plugins');
  const info = inspectManifest(from);
  if (info.status !== 'ok') throw new Error(statusText(info, vendorOf(src)));
  const to = path.join(dest, folder);
  if (fs.existsSync(to)) return { copied: 0, skipped: 1 };
  await fs.promises.mkdir(dest, { recursive: true });
  await fs.promises.cp(from, to, { recursive: true, errorOnExist: false, force: false });
  return { copied: 1, skipped: 0 };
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
      if (/touchportal|touch portal/i.test(out)) names.push('Touch Portal');
      resolve(names);
    };
    const [cmd, args] = process.platform === 'win32' ? ['tasklist', ['/fo', 'csv', '/nh']] : ['ps', ['-A', '-o', 'comm=']];
    execFile(cmd, args, { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => done(err ? '' : String(out)));
  });
}

module.exports = { prettyId, findPluginFolders, countPlugins, copyPlugins, copyOnePlugin, listPluginsIn, runningVendors, vendorOf, PLUGIN_RE };
