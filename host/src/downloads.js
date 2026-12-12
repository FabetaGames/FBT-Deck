// Vigia a pasta Downloads: quando chega um plugin baixado (.streamDeckPlugin, .zip com
// manifest.json...), avisa a página de configuração e o app da bandeja para instalar com um clique.
// Só avisa de arquivos que chegaram com o FBT Deck aberto; nada é instalado sem o clique.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { readZip, findRoot, inspectRoot } = require('./install');
const { inspectManifestBuffer, statusText } = require('./plugins');

const EXT_RE = /\.(streamDeckPlugin|streamDockPlugin|ulanziPlugin|tpp|zip)$/i;
const MAX_SIZE = 500 * 1024 * 1024;

// Pasta Downloads de verdade (o Windows deixa mudar de lugar; fica no registro).
function findDownloadsDir(cb) {
  if (process.env.FBTDECK_DOWNLOADS) return cb(process.env.FBTDECK_DOWNLOADS);
  const fallback = path.join(os.homedir(), 'Downloads');
  if (process.platform !== 'win32') return cb(fallback);
  execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
    '/v', '{374DE290-123F-4565-9164-39C4925E467B}'], { windowsHide: true }, (err, out) => {
    const m = !err && /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(String(out));
    const dir = m ? m[1].trim().replace(/%([^%]+)%/g, (_, v) => process.env[v] || process.env[v.toUpperCase()] || `%${v}%`) : '';
    cb(dir && fs.existsSync(dir) ? dir : fallback);
  });
}

// Olha dentro do arquivo: é um plugin? Funciona no FBT Deck?
function examine(file) {
  const buf = fs.readFileSync(file);
  let zip;
  try { zip = readZip(buf); } catch { return null; }
  const root = findRoot(zip.entries);
  if (!root) return null; // .zip qualquer, não é plugin: ignora sem avisar
  const top = root.dirParts[root.dirParts.length - 1] || '';
  if (/\.ulanziPlugin$/i.test(top)) return { status: 'ulanzi', problem: 'Plugins no formato Ulanzi ainda não são suportados.' };
  let info;
  try { info = inspectRoot(zip, root); } catch { return null; }
  const m = info.manifest || {};
  const id = top.replace(/\.sdPlugin$/i, '');
  if (!m.Name && !root.tp) {
    // Protegido: o nome costuma estar no en.json (traduções), que não é criptografado.
    const en = zip.entries.find((e) => e.parts.length === root.dirParts.length + 1 && e.parts[e.parts.length - 1].toLowerCase() === 'en.json');
    try { const n = en && JSON.parse(zip.data(en).toString('utf8').replace(/^\uFEFF/, '')).Name; if (typeof n === 'string' && n.trim()) m.Name = n.trim(); } catch {}
    if (!m.Name && id) m.Name = require('./sources').prettyId(id);
  }
  return {
    status: info.status,
    format: root.tp ? 'tp' : undefined,
    name: (typeof m.Name === 'string' && m.Name.trim()) || id || path.basename(file),
    version: m.Version || '',
    actions: (m.Actions || []).length,
    problem: statusText(info) || undefined,
  };
}

function watchDownloads({ log, onChange, enabled = () => true }) {
  const pending = new Map(); // id -> { id, file, name, ... }
  const seen = new Map();    // caminho -> mtime já tratado
  let dir = null, watcher = null, timer = null, scanTimer = null;

  const list = () => [...pending.values()].map(({ file, ...x }) => ({ ...x, fileName: path.basename(file) }));
  const changed = () => onChange && onChange(list());

  function scan() {
    if (!dir || !enabled()) return;
    let names;
    try { names = fs.readdirSync(dir); } catch { return; }
    let dirty = false;
    for (const n of names) {
      if (!EXT_RE.test(n)) continue;
      const file = path.join(dir, n);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile() || st.size === 0 || st.size > MAX_SIZE) continue;
      if (seen.get(file) === st.mtimeMs) continue;
      // Ainda baixando? Espera o tamanho parar de mudar.
      if (Date.now() - st.mtimeMs < 1500) { queue(); continue; }
      seen.set(file, st.mtimeMs);
      let info;
      try { info = examine(file); } catch { info = null; }
      if (!info) continue;
      for (const [id, p] of pending) if (p.file === file) pending.delete(id);
      const id = crypto.randomBytes(8).toString('hex');
      pending.set(id, { id, file, ...info, at: Date.now() });
      log(`Plugin baixado: ${info.name} (${n})${info.status === 'ok' ? '' : ' - ' + info.problem}`);
      dirty = true;
    }
    for (const [id, p] of pending) if (!fs.existsSync(p.file)) { pending.delete(id); dirty = true; }
    if (dirty) changed();
  }
  // Marca o que já está na pasta como visto, sem avisar (ao abrir o FBT Deck ou religar o aviso).
  function baseline() {
    if (!dir) return;
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    for (const n of names) {
      if (!EXT_RE.test(n)) continue;
      try { const f = path.join(dir, n); seen.set(f, fs.statSync(f).mtimeMs); } catch {}
    }
  }
  function queue() { clearTimeout(timer); timer = setTimeout(scan, 1600); }

  findDownloadsDir((d) => {
    dir = d;
    if (!fs.existsSync(dir)) { log(`Pasta Downloads não encontrada (${dir}); aviso de plugin baixado desligado.`); return; }
    baseline();
    try { watcher = fs.watch(dir, { persistent: false }, queue); watcher.on('error', () => {}); } catch {}
    scanTimer = setInterval(scan, 5000); // reforço: fs.watch às vezes perde eventos
    scanTimer.unref();
  });

  return {
    dir: () => dir,
    list,
    get: (id) => pending.get(id),
    dismiss(id) { if (pending.delete(id)) changed(); },
    done(id) { if (pending.delete(id)) changed(); },
    baseline() { baseline(); pending.clear(); changed(); },
    stop() { clearInterval(scanTimer); clearTimeout(timer); if (watcher) watcher.close(); },
  };
}

module.exports = { watchDownloads, findDownloadsDir };
