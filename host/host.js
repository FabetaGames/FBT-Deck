#!/usr/bin/env node
// FBT Deck: transforma o celular num Stream Deck usando plugins do SDK Elgato.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Deck } = require('./src/deck');
const { startPhoneServer, startPluginServer, startDiscovery } = require('./src/server');
const sources = require('./src/sources');

// Instalado: o app da bandeja passa FBTDECK_DATA (%APPDATA%\FBT Deck Mobile).
// Rodando do código-fonte: usa host/data.
const dataDir = path.resolve(process.env.FBTDECK_DATA || path.join(__dirname, 'data'));
const cfgFile = path.join(dataDir, 'config.json');
const userPlugins = path.join(dataDir, 'plugins');
fs.mkdirSync(userPlugins, { recursive: true });

const defaults = {
  port: 3900,                 // porta que o celular acessa
  pluginPort: 28196,          // porta local dos plugins (só 127.0.0.1)
  discoveryPort: 3901,        // UDP: o app Android acha o PC sozinho
  bind: '0.0.0.0',
  pluginDirs: [userPlugins, path.join(__dirname, 'plugins')], // a primeira é a do usuário
  language: 'en',
  browserPath: '',            // opcional: caminho do Chrome/Edge para plugins HTML
  sources: {},                // pastas de plugins de outros Stream Decks: { caminho: 'use' | 'ignore' }
  mdnsName: 'fbtdeck',        // nome na rede local: http://fbtdeck.local:3900 ('' desliga)
};
let saved = {};
try { saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
const cfg = { ...defaults, ...saved };
if (!cfg.token) cfg.token = crypto.randomBytes(24).toString('base64url');
if (!cfg.pin) cfg.pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
const saveCfg = () => {
  const { dataDir: _d, userPlugins: _u, ...plain } = cfg;
  const tmp = cfgFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(plain, null, 2));
  fs.renameSync(tmp, cfgFile);
};
saveCfg();
cfg.dataDir = dataDir;

const log = (m) => console.log(`${new Date().toTimeString().slice(0, 8)} ${m}`);

cfg.userPlugins = userPlugins;

// Pastas usadas: as do FBT Deck primeiro (têm prioridade) e depois as de outros Stream Decks.
const effectiveDirs = () => [
  ...cfg.pluginDirs,
  ...Object.entries(cfg.sources).filter(([p, mode]) => mode === 'use' && fs.existsSync(p)).map(([p]) => p),
];

// Gerencia as pastas de plugins de outros softwares (Elgato, Mirabox, Ulanzi...).
const sourceMgr = {
  scanning: false,
  found: [],
  async rescan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      this.found = await sources.findPluginFolders({ exclude: [userPlugins, ...cfg.pluginDirs] });
      let added = 0;
      for (const f of this.found) if (!(f.path in cfg.sources)) { cfg.sources[f.path] = 'use'; added++; }
      if (added) {
        log(`${added} pasta(s) de plugins de outros Stream Decks encontrada(s)`);
        saveCfg();
        deck.applyPluginDirs(effectiveDirs());
      }
    } catch (e) { log(`Busca de plugins falhou: ${e.message}`); }
    this.scanning = false;
  },
  async list() {
    const mineFolders = new Set(sources.listPluginsIn(userPlugins).flatMap((p) => [p.folder.toLowerCase(), p.uuid.toLowerCase()]));
    const items = Object.entries(cfg.sources).map(([p, mode]) => {
      const c = sources.countPlugins(p);
      if (!c) return null;
      const plugins = sources.listPluginsIn(p).map((pl) => ({
        ...pl, copied: mineFolders.has(pl.folder.toLowerCase()) || mineFolders.has(pl.uuid.toLowerCase()),
      }));
      return { path: p, vendor: sources.vendorOf(p), mode, sd: c.sd, ulanzi: c.ulanzi, plugins };
    }).filter(Boolean);
    return { items, scanning: this.scanning, running: await sources.runningVendors() };
  },
  async copyOne(p, folder) {
    if (!(p in cfg.sources)) throw new Error('pasta desconhecida');
    const r = await sources.copyOnePlugin(p, folder, userPlugins);
    deck.applyPluginDirs(effectiveDirs());
    log(`Copiado ${folder} de ${p}`);
    return r;
  },
  // Plugins na pasta do FBT Deck (os que dá para apagar).
  mine() {
    return {
      folder: userPlugins,
      plugins: sources.listPluginsIn(userPlugins).map((pl) => ({ ...pl, usedBy: deck.usageOf(pl.uuid) })),
    };
  },
  async remove(folder) {
    if (!/\.(sdPlugin|ulanziPlugin)$/i.test(folder) || folder !== path.basename(folder)) throw new Error('plugin inválido');
    const dir = path.join(userPlugins, folder);
    const info = sources.listPluginsIn(userPlugins).find((pl) => pl.folder === folder);
    if (!info) throw new Error('plugin não encontrado');
    await deck.stopPlugin(info.uuid);
    // No Windows o arquivo pode ficar preso alguns instantes depois do processo sair.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    deck.applyPluginDirs(effectiveDirs());
    log(`Plugin apagado: ${folder}`);
    return { ok: true, usedBy: deck.usageOf(info.uuid) };
  },
  setMode(p, mode) {
    if (!(p in cfg.sources) || !['use', 'ignore'].includes(mode)) throw new Error('pasta desconhecida');
    cfg.sources[p] = mode;
    saveCfg();
    deck.applyPluginDirs(effectiveDirs());
  },
  async copy(p) {
    if (!(p in cfg.sources)) throw new Error('pasta desconhecida');
    const r = await sources.copyPlugins(p, userPlugins);
    cfg.sources[p] = 'ignore'; // agora os plugins vivem na pasta do FBT Deck
    saveCfg();
    deck.applyPluginDirs(effectiveDirs());
    log(`Copiados ${r.copied} plugin(s) de ${p} (${r.skipped} já existiam)`);
    return r;
  },
};

const deck = new Deck({ dataDir, pluginDirs: effectiveDirs(), pluginPort: cfg.pluginPort, language: cfg.language, log });
const pluginSrv = startPluginServer(deck, cfg, log);
startPhoneServer(deck, cfg, log, sourceMgr);
startDiscovery(cfg, log);
if (cfg.mdnsName) require('./src/mdns').startMdns(cfg.mdnsName, cfg.port, log);
deck.start();
sourceMgr.rescan(); // em segundo plano; plugins novos aparecem quando a busca termina

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  log('Encerrando');
  deck.stopAll();
  pluginSrv.stop();
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
deck.on('shutdown-request', shutdown); // pedido pelo app da bandeja (POST /api/shutdown)
