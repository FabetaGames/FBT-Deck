// Núcleo do host: perfil (com páginas), teclas, ciclo de vida dos plugins,
// Property Inspector e o protocolo do SDK Elgato.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { scanPlugins, resolveCode, resolveImage } = require('./plugins');

const DEVICE_ID = 'FBTDECK00000000000000000000MOBILE';
const BUILTIN = 'fbtdeck.builtin';
const BUILTIN_DIR = path.join(__dirname, '..', 'builtin');
const hexId = () => crypto.randomBytes(16).toString('hex').toUpperCase();

class Deck extends EventEmitter {
  constructor({ dataDir, pluginDirs, pluginPort, language = 'en', log = console.log }) {
    super();
    this.dataDir = dataDir;
    this.pluginDirs = pluginDirs;
    this.pluginPort = pluginPort;
    this.portReady = false; // vira true em setPluginPort()
    this.language = language;
    this.log = log;
    this.profileFile = path.join(dataDir, 'profile.json');
    this.profile = { cols: 5, rows: 3, page: 0, pages: [{ keys: {} }], globalSettings: {} };
    this.rt = new Map();      // context -> { page, id, images: [], titles: [], state }
    this.prun = new Map();    // pluginUUID -> processo do plugin
    this.regMap = new Map();  // UUID de registro -> processo do plugin
    this.pressed = new Map(); // tecla pressionada -> context (o keyUp vai para quem recebeu o keyDown)
    this.pi = null;           // Property Inspector aberto: { conn, context }
    this._saveTimer = null;
  }

  // ---------- inicialização e persistência ----------
  start() {
    this.reloadPlugins();
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(this.profileFile, 'utf8')); } catch {}
    if (saved) {
      if (saved.keys && !saved.pages) { saved.pages = [{ keys: saved.keys }]; delete saved.keys; } // perfil da v0.1
      Object.assign(this.profile, saved);
    }
    if (!this.profile.pages.length) this.profile.pages = [{ keys: {} }];
    this.profile.page = Math.min(Math.max(0, this.profile.page | 0), this.profile.pages.length - 1);
    this.forEachKey((page, id, k) => {
      if (!k.context) k.context = hexId();
      this.rt.set(k.context, { page, id, images: [], titles: [], state: k.state || 0 });
    });
    for (const p of this.usedPlugins()) this.ensurePlugin(p);
  }

  // Chamado quando o servidor dos plugins abriu (talvez numa porta diferente da pedida):
  // só então os plugins são iniciados, já sabendo a porta certa.
  setPluginPort(port) {
    this.pluginPort = port;
    this.portReady = true;
    for (const p of this.usedPlugins()) this.ensurePlugin(p);
  }

  reloadPlugins() {
    const { plugins, actions } = scanPlugins([BUILTIN_DIR, ...this.pluginDirs], this.log);
    this.plugins = plugins;
    this.actions = actions;
    for (const pr of this.prun.values()) {
      const np = plugins.find((p) => p.uuid === pr.plugin.uuid);
      if (np) pr.plugin = np;
    }
    this.log(`${plugins.length - 1} plugin(s), ${actions.size} ação(ões) encontrada(s)`);
  }

  // Troca as pastas de plugins e já inicia os plugins que as teclas usam.
  applyPluginDirs(dirs) {
    this.pluginDirs = dirs;
    this.reloadPlugins();
    // Plugins que saíram da lista (ex.: "Remover"/deixar de usar) param de rodar.
    for (const uuid of [...this.prun.keys()]) if (!this.plugins.some((p) => p.uuid === uuid)) this.stopPlugin(uuid);
    for (const p of this.usedPlugins()) this.ensurePlugin(p);
    this.emit('layout', this.layout());
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.profileFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.profile, null, 2));
    fs.renameSync(tmp, this.profileFile);
  }

  // ---------- grade, páginas e teclas ----------
  get page() { return this.profile.page; }
  keys(page = this.page) { return this.profile.pages[page].keys; }
  forEachKey(cb) { this.profile.pages.forEach((pg, i) => Object.entries(pg.keys).forEach(([id, k]) => cb(i, id, k))); }

  isVisible(id) {
    const [c, r] = id.split(',').map(Number);
    return c < this.profile.cols && r < this.profile.rows;
  }
  isLive(page, id) { return page === this.page && this.isVisible(id); }
  coords(id) { const [column, row] = id.split(',').map(Number); return { column, row }; }

  usedPlugins() {
    const set = new Set();
    this.forEachKey((page, id, k) => {
      const a = this.actions.get(k.action);
      if (a && !a.plugin.builtin) set.add(a.plugin);
    });
    return [...set];
  }

  defaultImage(act, state) {
    const st = act.states[state] || act.states[0] || {};
    const rel = resolveImage(act.plugin, st.Image) || resolveImage(act.plugin, act.def.Icon);
    return rel ? `/asset/${act.plugin.idx}/${rel.split(/[\\/]/).map(encodeURIComponent).join('/')}` : null;
  }

  keyView(id, page = this.page) {
    const k = this.keys(page)[id];
    if (!k || !this.isVisible(id)) return { id, empty: true };
    const act = this.actions.get(k.action);
    if (!act) return { id, missing: true, title: '?' };
    const rt = this.rt.get(k.context);
    const s = rt.state;
    const st = act.states[s] || {};
    let title = k.title != null ? k.title : (rt.titles[s] != null ? rt.titles[s] : st.Title || '');
    if (act.uuid === `${BUILTIN}.page` && k.title == null) title = `Página ${(k.settings && k.settings.page) || 1}`;
    const mine = (k.icons && k.icons[s]) || null; // ícone escolhido pelo usuário
    const ks = k.style || {};                      // aparência escolhida pelo usuário
    return {
      id,
      image: ks.hideImage ? null : (k.lockIcon && mine) || rt.images[s] || mine || this.defaultImage(act, s),
      title,
      show: ks.show != null ? ks.show : st.ShowTitle !== false,
      align: ks.align || st.TitleAlignment || 'bottom',
      size: ks.size || Number(st.FontSize) || 0,
      color: ks.color || st.TitleColor || '#ffffff',
      bg: ks.bg || null,
      pi: !!this.piPath(act),
    };
  }

  layout() {
    const keys = [];
    for (let r = 0; r < this.profile.rows; r++)
      for (let c = 0; c < this.profile.cols; c++) keys.push(this.keyView(`${c},${r}`));
    return { cols: this.profile.cols, rows: this.profile.rows, page: this.page, pages: this.profile.pages.length, keys };
  }

  actionList() {
    return this.plugins
      .filter((p) => p.actions.length)
      .map((p) => ({
        plugin: p.builtin ? 'FBT Deck (navegação)' : p.name,
        uuid: p.uuid,
        code: p.builtin ? 'interno' : (resolveCode(p) || {}).kind || 'nenhum',
        actions: p.actions.filter((a) => a.def.VisibleInActionsList !== false).map((a) => ({ uuid: a.uuid, name: a.name, icon: this.defaultImage(a, 0) })),
      }));
  }

  emitKey(page, id) { if (this.isLive(page, id)) this.emit('key', this.keyView(id)); }

  assignKey(id, actionUUID, page = this.page) {
    if (!/^\d+,\d+$/.test(id)) throw new Error('tecla inválida');
    if (!this.profile.pages[page]) throw new Error('página inválida');
    const keys = this.keys(page);
    const old = keys[id];
    if (old) {
      if (this.pi && this.pi.context === old.context) this.pi.conn.close();
      if (this.isLive(page, id)) this._appear(old, id, false);
      this.rt.delete(old.context);
      delete keys[id];
    }
    if (actionUUID) {
      const act = this.actions.get(actionUUID);
      if (!act) throw new Error('ação desconhecida');
      const k = { action: actionUUID, context: hexId(), settings: {}, state: 0 };
      if (act.uuid === `${BUILTIN}.page`) k.settings = { page: 1 };
      keys[id] = k;
      this.rt.set(k.context, { page, id, images: [], titles: [], state: 0 });
      if (!act.plugin.builtin) {
        const pr = this.ensurePlugin(act.plugin);
        if (pr && pr.conn && this.isLive(page, id)) this._appear(k, id, true);
      }
    }
    this.save();
    this.emitKey(page, id);
  }

  // Ícone personalizado: state = número do estado ou 'all'; image = data URL, null (volta ao
  // do plugin) ou undefined (não mexe, só muda o "manter meu ícone").
  setIcon(id, state, image, lock, page = this.page) {
    const k = this.keys(page)[id];
    if (!k) throw new Error('tecla vazia');
    const act = this.actions.get(k.action);
    const n = act ? act.states.length : 1;
    if (image !== undefined) {
      if (image !== null) {
        if (typeof image !== 'string' || !/^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/.test(image)) throw new Error('imagem inválida');
        if (image.length > 1.5 * 1024 * 1024) throw new Error('imagem grande demais');
      }
      const icons = (k.icons || []).slice(0, n);
      const targets = state === 'all' ? [...Array(n).keys()] : [Number(state)];
      for (const i of targets) {
        if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error('estado inválido');
        icons[i] = image || null;
      }
      k.icons = icons.some(Boolean) ? icons : undefined;
    }
    if (lock !== undefined) k.lockIcon = lock ? true : undefined;
    this.save();
    this.emitKey(page, id);
  }

  // Aparência da tecla: título (mostrar, posição, tamanho, cor) e fundo (cor, esconder ícone).
  // Campos com null voltam ao padrão do plugin; campos ausentes não mudam.
  setStyle(id, patch, page = this.page) {
    const k = this.keys(page)[id];
    if (!k) throw new Error('tecla vazia');
    const st = { ...(k.style || {}) };
    const color = (v) => { if (!/^#[0-9a-f]{6}$/i.test(v)) throw new Error('cor inválida'); return v; };
    const rules = {
      show: (v) => !!v,
      align: (v) => { if (!['top', 'middle', 'bottom'].includes(v)) throw new Error('posição inválida'); return v; },
      size: (v) => { v = Math.round(Number(v)); if (!(v >= 6 && v <= 40)) throw new Error('tamanho inválido'); return v; },
      color, bg: color,
      hideImage: (v) => !!v,
    };
    for (const [f, rule] of Object.entries(rules)) {
      if (!(f in patch)) continue;
      if (patch[f] === null) delete st[f];
      else st[f] = rule(patch[f]);
    }
    if (st.hideImage === false) delete st.hideImage;
    k.style = Object.keys(st).length ? st : undefined;
    this.save();
    this.emitKey(page, id);
  }

  // Move um botão para outra posição (ou página). Se o destino estiver ocupado, os dois trocam de lugar.
  // A ação, as configurações, o ícone e a aparência vão junto.
  moveKey(fromId, toId, toPage = this.page, fromPage = this.page) {
    const valid = (id) => /^\d+,\d+$/.test(id);
    if (!valid(fromId) || !valid(toId)) throw new Error('tecla inválida');
    if (!this.profile.pages[fromPage] || !this.profile.pages[toPage]) throw new Error('página inválida');
    if (fromPage === toPage && fromId === toId) return;
    const A = this.keys(fromPage)[fromId];
    const B = this.keys(toPage)[toId];
    if (!A) throw new Error('não há botão para mover');
    const moves = [[A, fromPage, fromId, toPage, toId]];
    if (B) moves.push([B, toPage, toId, fromPage, fromId]);
    for (const [k, pg, id] of moves) if (this.isLive(pg, id)) this._appear(k, id, false);
    delete this.keys(fromPage)[fromId];
    delete this.keys(toPage)[toId];
    for (const [k, , , pg, id] of moves) {
      this.keys(pg)[id] = k;
      const rt = this.rt.get(k.context);
      if (rt) { rt.page = pg; rt.id = id; }
    }
    this.pressed.delete(fromId);
    this.pressed.delete(toId);
    for (const [k, , , pg, id] of moves) {
      if (!this.isLive(pg, id)) continue;
      const act = this.actions.get(k.action);
      const pr = act && this.ensurePlugin(act.plugin);
      if (pr && pr.conn) this._appear(k, id, true);
    }
    this.save();
    if (fromPage === this.page) this.emit('key', this.keyView(fromId));
    if (toPage === this.page) this.emit('key', this.keyView(toId));
  }

  setTitle(id, title, page = this.page) {
    const k = this.keys(page)[id];
    if (!k) return;
    k.title = title === '' || title == null ? undefined : String(title);
    this.save();
    this.emitKey(page, id);
  }

  _appearAll(appear) {
    for (const [id, k] of Object.entries(this.keys())) {
      if (!this.isVisible(id)) continue;
      const act = this.actions.get(k.action);
      if (!act || act.plugin.builtin) continue;
      const pr = appear ? this.ensurePlugin(act.plugin) : this.prun.get(act.plugin.uuid);
      if (pr && pr.conn) this._appear(k, id, appear);
    }
  }

  setGrid(cols, rows) {
    cols = Math.max(1, Math.min(12, cols | 0));
    rows = Math.max(1, Math.min(8, rows | 0));
    this._appearAll(false);
    for (const pr of this.prun.values()) this._toPlugin(pr, { event: 'deviceDidDisconnect', device: DEVICE_ID });
    this.profile.cols = cols;
    this.profile.rows = rows;
    for (const pr of this.prun.values()) this._deviceConnect(pr);
    this._appearAll(true);
    this.save();
    this.emit('layout', this.layout());
  }

  setPage(n) {
    n = n | 0;
    if (n < 0 || n >= this.profile.pages.length || n === this.page) return;
    this._appearAll(false);
    this.profile.page = n;
    this._appearAll(true);
    this.save();
    this.emit('layout', this.layout());
  }

  addPage() {
    this.profile.pages.push({ keys: {} });
    this.save();
    this.emit('layout', this.layout());
    return this.profile.pages.length - 1;
  }

  removePage(n) {
    n = n | 0;
    if (this.profile.pages.length <= 1) throw new Error('é preciso ter ao menos uma página');
    if (!this.profile.pages[n]) throw new Error('página inválida');
    const wasCurrent = n === this.page;
    if (wasCurrent) this._appearAll(false);
    for (const k of Object.values(this.keys(n))) {
      if (this.pi && this.pi.context === k.context) this.pi.conn.close();
      this.rt.delete(k.context);
    }
    this.profile.pages.splice(n, 1);
    for (const rt of this.rt.values()) if (rt.page > n) rt.page--;
    if (this.page > n || this.page >= this.profile.pages.length) this.profile.page = Math.max(0, this.page - 1);
    if (wasCurrent) this._appearAll(true);
    this.save();
    this.emit('layout', this.layout());
  }

  // ---------- entrada vinda do celular ----------
  press(id) {
    const k = this.keys()[id];
    if (!k || !this.isVisible(id)) return;
    this.pressed.set(id, k.context);
    this._keyEvent(k, id, 'keyDown');
  }

  release(id) {
    const ctx = this.pressed.get(id);
    this.pressed.delete(id);
    const ref = ctx && this._byContext(ctx);
    if (!ref) return;
    const { k, rt } = ref;
    const act = this.actions.get(k.action);
    if (!act) return;
    if (act.plugin.builtin) return this._builtin(act, k);
    this._keyEvent(k, rt.id, 'keyUp');
    if (act.states.length > 1 && !act.def.DisableAutomaticStates) {
      rt.state = k.state = (rt.state + 1) % act.states.length;
      this.save();
      this.emitKey(rt.page, rt.id);
    }
  }

  _builtin(act, k) {
    const n = this.profile.pages.length;
    if (act.uuid === `${BUILTIN}.next`) this.setPage((this.page + 1) % n);
    else if (act.uuid === `${BUILTIN}.prev`) this.setPage((this.page - 1 + n) % n);
    else if (act.uuid === `${BUILTIN}.page`) this.setPage(((k.settings && k.settings.page) || 1) - 1);
  }

  _keyEvent(k, id, event) {
    const act = this.actions.get(k.action);
    if (!act || act.plugin.builtin) return;
    const pr = this.prun.get(act.plugin.uuid);
    this._toPlugin(pr, {
      action: k.action, event, context: k.context, device: DEVICE_ID,
      payload: { settings: k.settings || {}, coordinates: this.coords(id), state: this.rt.get(k.context).state, isInMultiAction: false },
    });
  }

  // ---------- processos dos plugins ----------
  info(p) {
    const plat = process.platform;
    return {
      application: {
        font: '', language: this.language,
        platform: plat === 'win32' ? 'windows' : plat === 'darwin' ? 'mac' : 'linux',
        platformVersion: os.release(), version: '6.8.0.21000',
      },
      plugin: { uuid: p.uuid, version: p.manifest.Version || '1.0' },
      devicePixelRatio: 2,
      colors: {
        buttonPressedBackgroundColor: '#303030FF', buttonPressedBorderColor: '#646464FF',
        buttonPressedTextColor: '#969696FF', disabledColor: '#F7821B59',
        highlightColor: '#F7821BFF', mouseDownColor: '#CF6304FF',
      },
      devices: [{ id: DEVICE_ID, name: 'FBT Deck Mobile', size: { columns: this.profile.cols, rows: this.profile.rows }, type: 3 }],
    };
  }

  ensurePlugin(p) {
    if (p.builtin || this.portReady === false) return null;
    let pr = this.prun.get(p.uuid);
    if (pr) return pr;
    const code = resolveCode(p);
    if (!code || code.kind === 'unsupported') {
      this.log(`[${p.name}] não pode rodar aqui: ${code ? code.reason : 'sem CodePath'}`);
      return null;
    }
    pr = { plugin: p, kind: code.kind, code, regId: null, conn: null, proc: null, restarts: [], stopped: false, companion: null };
    this.prun.set(p.uuid, pr);
    this._launch(pr);
    this._startCompanion(pr);
    return pr;
  }

  // Programa auxiliar que o plugin precisa (ex.: Fabeta Atalhos, para apertar teclas do Windows).
  // Declarado no manifest como "FBTCompanion": { "windows": "pasta/programa.exe" } (também "mac"/"linux";
  // um .js roda com o Node embutido). O FBT Deck abre junto com o plugin e fecha ao parar.
  _startCompanion(pr) {
    const c = pr.plugin.manifest.FBTCompanion;
    if (!c || pr.companion) return;
    const key = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
    const rel = c[key];
    if (!rel) return;
    const file = path.join(pr.plugin.dir, rel);
    if (!file.startsWith(pr.plugin.dir + path.sep) || !fs.existsSync(file)) {
      this.log(`[${pr.plugin.name}] programa auxiliar não encontrado: ${rel}`);
      return;
    }
    const args = [
      '--allow-origin', `http://127.0.0.1:${this.pluginPort}`,
      '--allow-origin', `http://localhost:${this.pluginPort}`,
      '--parent', String(process.pid),
    ];
    const isJs = /\.(c|m)?js$/i.test(file);
    let proc;
    try {
      proc = spawn(isJs ? process.execPath : file, isJs ? [file, ...args] : args, { cwd: path.dirname(file), stdio: 'ignore', windowsHide: true });
    } catch (e) { this.log(`[${pr.plugin.name}] auxiliar não abriu: ${e.message}`); return; }
    pr.companion = proc;
    this.log(`[${pr.plugin.name}] auxiliar iniciado: ${path.basename(file)}`);
    proc.on('error', (e) => this.log(`[${pr.plugin.name}] auxiliar: ${e.message}`));
    proc.on('exit', (code) => {
      if (pr.companion === proc) pr.companion = null;
      if (code === 2) this.log(`[${pr.plugin.name}] auxiliar: porta ocupada (outro programa igual já está aberto)`);
    });
  }

  _stopCompanion(pr) {
    if (pr && pr.companion) { try { pr.companion.kill(); } catch {} pr.companion = null; }
  }

  _launch(pr) {
    const p = pr.plugin;
    if (pr.kind === 'tp') {
      // Plugin do Touch Portal: a ponte faz o papel do WebSocket do plugin.
      pr.conn = require('./touchportal').createBridge(this, pr);
      this._deviceConnect(pr);
      for (const [id, k] of Object.entries(this.keys())) {
        const a = this.actions.get(k.action);
        if (a && a.plugin.uuid === p.uuid && this.isVisible(id)) this._appear(k, id, true);
      }
      return;
    }
    if (pr.regId) this.regMap.delete(pr.regId);
    pr.regId = hexId();
    pr.conn = null;
    this.regMap.set(pr.regId, pr);
    if (pr.kind === 'html') {
      this.emit('html-load', { regId: pr.regId, plugin: p, code: pr.code });
      return;
    }
    const args = ['-port', String(this.pluginPort), '-pluginUUID', pr.regId, '-registerEvent', 'registerPlugin', '-info', JSON.stringify(this.info(p))];
    const cmd = pr.kind === 'node' ? process.execPath : pr.code.file;
    const cargs = pr.kind === 'node' ? [pr.code.file, ...args] : args;
    this.log(`[${p.name}] iniciando (${pr.kind})`);
    let proc;
    try {
      proc = spawn(cmd, cargs, { cwd: p.dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { this.log(`[${p.name}] falhou ao iniciar: ${e.message}`); return; }
    pr.proc = proc;
    const pipe = (s) => s.on('data', (d) => String(d).trimEnd().split('\n').forEach((l) => l && this.log(`[${p.name}] ${l}`)));
    pipe(proc.stdout); pipe(proc.stderr);
    proc.on('error', (e) => this.log(`[${p.name}] erro: ${e.message}`));
    proc.on('exit', (code) => {
      if (pr.proc !== proc) return;
      pr.proc = null;
      if (pr.stopped) return;
      const now = Date.now();
      pr.restarts = pr.restarts.filter((t) => now - t < 60000);
      if (pr.restarts.length >= 5) { this.log(`[${p.name}] caiu 5 vezes em 1 min; desistindo`); return; }
      pr.restarts.push(now);
      this.log(`[${p.name}] saiu (código ${code}); reiniciando`);
      setTimeout(() => !pr.stopped && this._launch(pr), 1000 * pr.restarts.length);
    });
  }

  // Para um plugin (antes de apagar a pasta dele). Resolve quando o processo terminar.
  stopPlugin(uuid) {
    const pr = this.prun.get(uuid);
    if (!pr) return Promise.resolve();
    pr.stopped = true;
    this._stopCompanion(pr);
    this.prun.delete(uuid);
    if (pr.regId) this.regMap.delete(pr.regId);
    if (pr.kind === 'tp') { const c = pr.conn; pr.conn = null; return c ? c.close() : Promise.resolve(); }
    if (pr.conn) pr.conn.close();
    if (pr.kind === 'html') { this.emit('html-unload', { plugin: pr.plugin }); return Promise.resolve(); }
    const proc = pr.proc;
    if (!proc) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 3000);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.kill(); } catch { clearTimeout(t); resolve(); }
    });
  }

  // Quantos botões (em todas as páginas) usam ações deste plugin.
  usageOf(pluginUUID) {
    let n = 0;
    this.forEachKey((page, id, k) => {
      const a = this.actions.get(k.action);
      if (a ? a.plugin.uuid === pluginUUID : String(k.action).startsWith(pluginUUID + '.')) n++;
    });
    return n;
  }

  stopAll() {
    if (this._saveTimer) this.flush();
    for (const pr of this.prun.values()) {
      pr.stopped = true;
      if (pr.proc) pr.proc.kill();
      if (pr.kind === 'tp' && pr.conn) pr.conn.close(true);
      this._stopCompanion(pr);
    }
  }

  // Dados que o host injeta numa página de plugin HTML.
  htmlBoot(regId) {
    const pr = this.regMap.get(regId);
    if (!pr) return null;
    return { port: this.pluginPort, regId, info: JSON.stringify(this.info(pr.plugin)), plugin: pr.plugin, file: pr.code.file };
  }

  // ---------- Property Inspector ----------
  piPath(act) { return act.def.PropertyInspectorPath || act.plugin.manifest.PropertyInspectorPath || null; }

  piContext(id, page = this.page) {
    const k = this.keys(page)[id];
    const act = k && this.actions.get(k.action);
    return act && this.piPath(act) ? k.context : null;
  }

  // Dados que o host injeta na página do Property Inspector.
  piBoot(context) {
    const ref = this._byContext(context);
    if (!ref) return null;
    const act = this.actions.get(ref.k.action);
    const rel = act && this.piPath(act);
    if (!rel) return null;
    const tp = act.plugin.tp ? require('./touchportal') : null;
    return {
      html: tp ? tp.piHtml(act.plugin, act.uuid) : undefined,
      port: this.pluginPort, context, plugin: act.plugin,
      file: path.join(act.plugin.dir, rel),
      info: JSON.stringify(this.info(act.plugin)),
      actionInfo: JSON.stringify({
        action: act.uuid, context, device: DEVICE_ID,
        payload: { settings: ref.k.settings || {}, coordinates: this.coords(ref.id) },
      }),
    };
  }

  _attachPI(conn, context) {
    const ref = this._byContext(context);
    if (!ref) return conn.close();
    if (this.pi) this.pi.conn.close();
    const pi = { conn, context };
    this.pi = pi;
    const act = this.actions.get(ref.k.action);
    const pr = this.prun.get(act.plugin.uuid);
    const base = { action: act.uuid, context, device: DEVICE_ID };
    this._toPlugin(pr, { ...base, event: 'propertyInspectorDidAppear' });
    conn.on('message', (text) => {
      let msg; try { msg = JSON.parse(text); } catch { return; }
      const r = this._byContext(context);
      if (!r) return;
      const pl = msg.payload || {};
      switch (msg.event) {
        case 'setSettings':
          r.k.settings = pl;
          this.save();
          this._toPlugin(pr, { ...base, event: 'didReceiveSettings', payload: { settings: pl, coordinates: this.coords(r.id), isInMultiAction: false } });
          if (act.plugin.builtin) this.emitKey(r.rt.page, r.id);
          break;
        case 'getSettings':
          conn.send({ ...base, event: 'didReceiveSettings', payload: { settings: r.k.settings || {}, coordinates: this.coords(r.id), isInMultiAction: false } });
          break;
        case 'setGlobalSettings':
          this.profile.globalSettings[act.plugin.uuid] = pl;
          this.save();
          this._toPlugin(pr, { event: 'didReceiveGlobalSettings', payload: { settings: pl } });
          break;
        case 'getGlobalSettings':
          conn.send({ event: 'didReceiveGlobalSettings', payload: { settings: this.profile.globalSettings[act.plugin.uuid] || {} } });
          break;
        case 'sendToPlugin':
          this._toPlugin(pr, { action: act.uuid, event: 'sendToPlugin', context, payload: pl });
          break;
        case 'openUrl': openUrl(pl.url, this.log); break;
        case 'logMessage': this.log(`[PI ${act.plugin.name}] ${pl.message}`); break;
      }
    });
    conn.on('close', () => {
      if (this.pi !== pi) return;
      this.pi = null;
      if (this._byContext(context)) this._toPlugin(this.prun.get(act.plugin.uuid), { ...base, event: 'propertyInspectorDidDisappear' });
    });
  }

  // ---------- WebSocket dos plugins ----------
  attachPluginSocket(conn) {
    let pr = null;
    const onFirst = (text) => {
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      conn.off('message', onFirst);
      if (msg.event === 'registerPropertyInspector') return this._attachPI(conn, msg.uuid);
      if (msg.event !== 'registerPlugin' || !this.regMap.has(msg.uuid)) return conn.close();
      pr = this.regMap.get(msg.uuid);
      if (pr.conn && pr.conn !== conn) pr.conn.close();
      pr.conn = conn;
      this.log(`[${pr.plugin.name}] registrado`);
      this._deviceConnect(pr);
      for (const [id, k] of Object.entries(this.keys())) {
        const a = this.actions.get(k.action);
        if (a && a.plugin.uuid === pr.plugin.uuid && this.isVisible(id)) this._appear(k, id, true);
      }
      conn.on('message', (t) => {
        let m;
        try { m = JSON.parse(t); } catch { return; }
        try { this._fromPlugin(pr, m); } catch (e) { this.log(`[${pr.plugin.name}] erro ao tratar ${m.event}: ${e.message}`); }
      });
    };
    conn.on('message', onFirst);
    conn.on('close', () => {
      if (pr && pr.conn === conn) {
        pr.conn = null;
        this.log(`[${pr.plugin.name}] desconectado`);
      }
    });
  }

  _toPlugin(pr, msg) { if (pr && pr.conn) pr.conn.send(msg); }

  _toPI(context, msg) { if (this.pi && this.pi.context === context) this.pi.conn.send(msg); }

  _deviceConnect(pr) {
    this._toPlugin(pr, {
      event: 'deviceDidConnect', device: DEVICE_ID,
      deviceInfo: { name: 'FBT Deck Mobile', type: 3, size: { columns: this.profile.cols, rows: this.profile.rows } },
    });
  }

  _appear(k, id, appear) {
    const act = this.actions.get(k.action);
    if (!act || act.plugin.builtin) return;
    const pr = this.prun.get(act.plugin.uuid);
    const rt = this.rt.get(k.context);
    this._toPlugin(pr, {
      action: k.action, event: appear ? 'willAppear' : 'willDisappear', context: k.context, device: DEVICE_ID,
      payload: { settings: k.settings || {}, coordinates: this.coords(id), controller: 'Keypad', state: rt ? rt.state : 0, isInMultiAction: false },
    });
  }

  _byContext(ctx) {
    const rt = this.rt.get(ctx);
    if (!rt || !this.profile.pages[rt.page]) return null;
    const k = this.keys(rt.page)[rt.id];
    return k && k.context === ctx ? { rt, k, id: rt.id } : null;
  }

  _fromPlugin(pr, msg) {
    const ev = msg.event;
    const pl = msg.payload || {};
    const uuid = pr.plugin.uuid;
    if (ev === 'setGlobalSettings') {
      this.profile.globalSettings[uuid] = pl;
      const ref = this.pi && this._byContext(this.pi.context);
      if (ref && this.actions.get(ref.k.action).plugin.uuid === uuid) this.pi.conn.send({ event: 'didReceiveGlobalSettings', payload: { settings: pl } });
      return this.save();
    }
    if (ev === 'getGlobalSettings') {
      return this._toPlugin(pr, { event: 'didReceiveGlobalSettings', payload: { settings: this.profile.globalSettings[uuid] || {} } });
    }
    if (ev === 'openUrl') return openUrl(pl.url, this.log);
    if (ev === 'logMessage') return this.log(`[${pr.plugin.name}] ${pl.message}`);

    const ref = this._byContext(msg.context);
    if (!ref) return;
    const { rt, k, id } = ref;
    const act = this.actions.get(k.action);
    const forStates = (arr, v) => {
      if (pl.state === undefined || pl.state === null) act.states.forEach((_, i) => (arr[i] = v));
      else arr[pl.state] = v;
    };
    switch (ev) {
      case 'setImage':
        forStates(rt.images, normalizeImage(pl.image));
        break;
      case 'setTitle':
        forStates(rt.titles, pl.title == null || pl.title === '' ? null : String(pl.title));
        break;
      case 'setState':
        if (Number.isInteger(pl.state) && pl.state >= 0 && pl.state < act.states.length) {
          rt.state = k.state = pl.state;
          this.save();
        }
        break;
      case 'setSettings':
        k.settings = pl;
        this.save();
        this._toPI(k.context, { action: k.action, event: 'didReceiveSettings', context: k.context, device: DEVICE_ID, payload: { settings: pl, coordinates: this.coords(id), isInMultiAction: false } });
        return;
      case 'getSettings':
        return this._toPlugin(pr, {
          action: k.action, event: 'didReceiveSettings', context: k.context, device: DEVICE_ID,
          payload: { settings: k.settings || {}, coordinates: this.coords(id), isInMultiAction: false },
        });
      case 'sendToPropertyInspector':
        return this._toPI(k.context, { action: k.action, event: 'sendToPropertyInspector', context: k.context, payload: pl });
      case 'showOk':
      case 'showAlert':
        if (this.isLive(rt.page, id)) this.emit('feedback', { id, kind: ev === 'showOk' ? 'ok' : 'alert' });
        return;
      default:
        return; // eventos ainda não suportados são ignorados
    }
    this.emitKey(rt.page, id);
  }
}

// O SDK aceita data URLs em base64 ou SVG "cru"; padroniza para algo que o <img> aceite.
function normalizeImage(img) {
  if (!img || typeof img !== 'string') return null;
  if (img.startsWith('<svg') || img.startsWith('<?xml')) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(img);
  const m = /^data:image\/svg\+xml(;[^,]*)?,(.*)$/s.exec(img);
  if (m && !/;base64/i.test(m[1] || '')) {
    let body = m[2];
    try { body = decodeURIComponent(body); } catch {}
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(body);
  }
  return img.startsWith('data:image/') ? img : null;
}

function openUrl(url, log) {
  if (!/^https?:\/\//i.test(url || '')) return log(`openUrl ignorado: ${url}`);
  const plat = process.platform;
  const [cmd, args] = plat === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : plat === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch {}
}

module.exports = { Deck, DEVICE_ID, BUILTIN, normalizeImage };
