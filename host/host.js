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
  webPort: 80,                // também responde na porta 80 (sem ":3900" no endereço); 0 desliga
  pluginPort: 39196,          // porta local dos plugins (só 127.0.0.1); se ocupada, usa outra livre
  discoveryPort: 3901,        // UDP: o app Android acha o PC sozinho
  bind: '0.0.0.0',
  pluginDirs: [userPlugins, path.join(__dirname, 'plugins')], // a primeira é a do usuário
  language: 'en',
  browserPath: '',            // opcional: caminho do Chrome/Edge para plugins HTML
  sources: {},                // outros Stream Decks: { pasta: { use: [plugins .sdPlugin escolhidos] } }
  mdnsName: 'fbtdeck',        // nome na rede local: http://fbtdeck.local:3900 ('' desliga)
  watchDownloads: true,       // avisa quando um plugin é baixado na pasta Downloads
};
let saved = {};
try { saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
const cfg = { ...defaults, ...saved };
// Até a v0.9.1 a porta dos plugins era a 28196, a mesma do programa oficial da Elgato:
// com os dois abertos, quem abrisse depois não funcionava. Passa para a nova porta padrão.
if (cfg.pluginPort === 28196) cfg.pluginPort = defaults.pluginPort;
if (!cfg.token) cfg.token = crypto.randomBytes(24).toString('base64url');
if (!cfg.pin) cfg.pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
const saveCfg = () => {
  const { dataDir: _d, userPlugins: _u, pluginPortLive: _l, ...plain } = cfg;
  const tmp = cfgFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(plain, null, 2));
  fs.renameSync(tmp, cfgFile);
};
saveCfg();
cfg.dataDir = dataDir;

const log = (m) => console.log(`${new Date().toTimeString().slice(0, 8)} ${m}`);

cfg.userPlugins = userPlugins;

// Plugins de outros Stream Decks: cfg.sources[pasta] = { use: [pastas .sdPlugin escolhidas] }.
// Só os escolhidos (e os da pasta do FBT Deck) aparecem na aba Ações.
// Valores antigos: 'use' (pasta inteira, migrado depois de iniciar) e 'ignore'.
const srcUse = (p) => {
  const v = cfg.sources[p];
  return v && typeof v === 'object' && Array.isArray(v.use) ? v.use : [];
};
// Plugins que já vêm com o FBT Deck (ex.: Fabeta OBS Plugin). Ficam depois da pasta do usuário,
// então uma cópia mais nova que o usuário instalar tem prioridade.
const bundledPlugins = path.join(__dirname, 'bundled-plugins');
const effectiveDirs = () => [
  ...cfg.pluginDirs.slice(0, 1),
  bundledPlugins,
  ...cfg.pluginDirs.slice(1),
  ...Object.entries(cfg.sources).map(([p, v]) => {
    if (!fs.existsSync(p)) return null;
    if (v === 'use') return p; // formato antigo: até migrar
    return srcUse(p).length ? { path: p, only: srcUse(p) } : null;
  }).filter(Boolean),
];

// Gerencia as pastas de plugins de outros softwares (Elgato, Mirabox, Ulanzi...).
const sourceMgr = {
  scanning: false,
  found: [],
  known(p) { if (!(p in cfg.sources)) throw new Error('pasta desconhecida'); },
  // Converte o formato antigo: mantém marcados só os plugins que algum botão usa.
  migrate() {
    let changed = false;
    for (const [p, v] of Object.entries(cfg.sources)) {
      if (typeof v !== 'string') {
        // Tira da lista "Usar" os que não funcionam no FBT Deck (ex.: protegidos pela loja da Elgato).
        const bad = new Set(sources.listPluginsIn(p).filter((pl) => pl.status !== 'ok').map((pl) => pl.folder.toLowerCase()));
        const use = srcUse(p).filter((f) => !bad.has(f.toLowerCase()));
        if (use.length !== srcUse(p).length) { cfg.sources[p] = { use }; changed = true; }
        continue;
      }
      const use = v === 'use' ? sources.listPluginsIn(p).filter((pl) => pl.kind === 'sd' && deck.usageOf(pl.uuid) > 0).map((pl) => pl.folder) : [];
      cfg.sources[p] = { use };
      changed = true;
    }
    if (changed) { saveCfg(); deck.applyPluginDirs(effectiveDirs()); }
  },
  async rescan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      this.found = await sources.findPluginFolders({ exclude: [userPlugins, bundledPlugins, ...cfg.pluginDirs] });
      let added = 0;
      for (const f of this.found) if (!(f.path in cfg.sources)) { cfg.sources[f.path] = { use: [] }; added++; }
      if (added) {
        log(`${added} pasta(s) de plugins de outros Stream Decks encontrada(s)`);
        saveCfg();
      }
    } catch (e) { log(`Busca de plugins falhou: ${e.message}`); }
    this.scanning = false;
  },
  async list() {
    const mine = [...sources.listPluginsIn(userPlugins), ...sources.listPluginsIn(bundledPlugins)];
    const mineKeys = new Set(mine.flatMap((p) => [p.folder.toLowerCase(), p.uuid.toLowerCase()]));
    const items = Object.keys(cfg.sources).map((p) => {
      const c = sources.countPlugins(p);
      if (!c) return null;
      const use = new Set(srcUse(p).map((f) => f.toLowerCase()));
      const plugins = sources.listPluginsIn(p).map((pl) => ({
        ...pl,
        copied: mineKeys.has(pl.folder.toLowerCase()) || mineKeys.has(pl.uuid.toLowerCase()),
        used: use.has(pl.folder.toLowerCase()),
        usedBy: deck.usageOf(pl.uuid),
      }));
      const blocked = plugins.filter((x) => x.status === 'protected').length;
      return { path: p, vendor: sources.vendorOf(p), sd: c.sd, ulanzi: c.ulanzi, blocked, inUse: plugins.filter((x) => x.used).length, plugins };
    }).filter(Boolean);
    return { items, scanning: this.scanning, running: await sources.runningVendors() };
  },
  // Marca/desmarca "Usar" de um plugin (folder) ou de todos (folder = null).
  setUse(p, folder, use) {
    this.known(p);
    const all = sources.listPluginsIn(p).filter((pl) => pl.kind === 'sd');
    // Só os que funcionam podem ser marcados; desmarcar vale para qualquer um.
    const avail = all.filter((pl) => pl.status === 'ok').map((pl) => pl.folder);
    let list = new Set(srcUse(p));
    if (folder == null) list = use ? new Set(avail) : new Set();
    else {
      const pl = all.find((x) => x.folder === folder);
      if (!pl) throw new Error('plugin não encontrado');
      if (use && pl.status !== 'ok') throw new Error(pl.problem);
      if (use) list.add(folder); else list.delete(folder);
    }
    cfg.sources[p] = { use: [...list].filter((f) => avail.includes(f)) };
    saveCfg();
    deck.applyPluginDirs(effectiveDirs());
  },
  // Depois de copiar, o plugin passa a vir da pasta do FBT Deck: tira da lista "Usar".
  dropUse(p, folders) {
    const drop = new Set(folders.map((f) => f.toLowerCase()));
    cfg.sources[p] = { use: srcUse(p).filter((f) => !drop.has(f.toLowerCase())) };
    saveCfg();
  },
  async copyOne(p, folder) {
    this.known(p);
    const r = await sources.copyOnePlugin(p, folder, userPlugins);
    this.dropUse(p, [folder]);
    deck.applyPluginDirs(effectiveDirs());
    log(`Copiado ${folder} de ${p}`);
    return r;
  },
  async copy(p) {
    this.known(p);
    const r = await sources.copyPlugins(p, userPlugins);
    this.dropUse(p, sources.listPluginsIn(p).map((pl) => pl.folder));
    deck.applyPluginDirs(effectiveDirs());
    log(`Copiados ${r.copied} plugin(s) de ${p} (${r.skipped} já existiam)`);
    return r;
  },
  // Meus plugins: os da pasta do FBT Deck (dá para apagar) e os "emprestados" de outros
  // Stream Decks marcados como Usar (dá só para remover da lista; a pasta original fica intacta).
  mine() {
    const own = sources.listPluginsIn(userPlugins).map((pl) => ({ ...pl, usedBy: deck.usageOf(pl.uuid), borrowed: false }));
    const ownIds = new Set(own.map((p) => p.uuid.toLowerCase()));
    // Incluídos no FBT Deck: não dá para apagar (vêm com o programa); se houver cópia do usuário, ela vale.
    for (const pl of sources.listPluginsIn(bundledPlugins)) {
      if (ownIds.has(pl.uuid.toLowerCase())) continue;
      own.push({ ...pl, usedBy: deck.usageOf(pl.uuid), borrowed: false, bundled: true });
      ownIds.add(pl.uuid.toLowerCase());
    }
    const borrowed = [];
    for (const p of Object.keys(cfg.sources)) {
      const use = new Set(srcUse(p).map((f) => f.toLowerCase()));
      if (!use.size) continue;
      for (const pl of sources.listPluginsIn(p)) {
        if (!use.has(pl.folder.toLowerCase()) || ownIds.has(pl.uuid.toLowerCase())) continue;
        borrowed.push({ ...pl, usedBy: deck.usageOf(pl.uuid), borrowed: true, source: p, vendor: sources.vendorOf(p) });
      }
    }
    return { folder: userPlugins, plugins: [...own, ...borrowed].sort((a, b) => a.name.localeCompare(b.name)) };
  },
  // Loja (catálogo aberto do OpenAction/OpenDeck).
  storeList(force) { return store.list(force); },
  async storeInstall(id) {
    const r = await store.install(id);
    return r;
  },
  // Plugins que chegaram na pasta Downloads (aviso "Plugin baixado: instalar?").
  downloads() {
    return { enabled: !!cfg.watchDownloads, dir: dl ? dl.dir() : null, items: cfg.watchDownloads && dl ? dl.list() : [] };
  },
  async installDownload(id) {
    const item = dl && dl.get(id);
    if (!item) throw new Error('Esse arquivo não está mais na lista (foi apagado ou já instalado).');
    if (item.status !== 'ok') throw new Error(item.problem || 'Esse plugin não funciona no FBT Deck.');
    let buf;
    try { buf = await fs.promises.readFile(item.file); } catch { dl.done(id); throw new Error('Não consegui abrir o arquivo baixado (foi movido ou apagado?).'); }
    const r = await this.install(buf);
    dl.done(id);
    return r;
  },
  dismissDownload(id) { if (dl) dl.dismiss(id); return { ok: true }; },
  setWatchDownloads(on) {
    cfg.watchDownloads = on;
    saveCfg();
    if (on && dl) dl.baseline(); // o que foi baixado com o aviso desligado não gera aviso agora
    return this.downloads();
  },
  // Instala um plugin baixado (.streamDeckPlugin / .zip) na pasta do FBT Deck.
  async install(buf) {
    const r = await require('./src/install').installPlugin(buf, userPlugins, { stop: (uuid) => deck.stopPlugin(uuid) });
    deck.applyPluginDirs(effectiveDirs());
    log(`Plugin ${r.updated ? 'atualizado' : 'instalado'}: ${r.name} (${r.folder})`);
    return { ok: true, ...r };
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
};

let dl = null; // vigia da pasta Downloads (criado abaixo)
const store = require('./src/store').createStore({
  dataDir, log,
  installedIds: () => new Set(deck.plugins.map((p) => String(p.uuid).toLowerCase())),
  install: (buf) => sourceMgr.install(buf),
});
const deck = new Deck({ dataDir, pluginDirs: effectiveDirs(), pluginPort: cfg.pluginPort, language: cfg.language, log });
const pluginSrv = startPluginServer(deck, cfg, log);
startPhoneServer(deck, cfg, log, sourceMgr);
startDiscovery(cfg, log);
if (cfg.mdnsName) require('./src/mdns').startMdns(cfg.mdnsName, cfg.port, log);
deck.start();
pluginSrv.ready.then((port) => deck.setPluginPort(port)); // plugins iniciam com a porta que de fato abriu
sourceMgr.migrate();
dl = require('./src/downloads').watchDownloads({ log, enabled: () => !!cfg.watchDownloads });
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
