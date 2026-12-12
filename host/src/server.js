// Servidores HTTP/WebSocket: um na rede (celular + config) e um só local (plugins).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { acceptUpgrade } = require('./ws');
const { safeJoin } = require('./plugins');

const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
// Proteções para o que só o próprio PC pode fazer:
// - Host precisa ser 127.0.0.1/localhost (bloqueia DNS rebinding);
// - Origin, se houver, precisa ser a própria página (bloqueia sites tentando mexer no host).
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const hostIsLocal = (req) => LOCAL_HOSTS.has(String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase());
const originOk = (req) => !req.headers.origin || req.headers.origin === `http://${req.headers.host}`;
const trustedLocal = (req) => isLoopback(req) && hostIsLocal(req) && originOk(req);

function openFolder(dir) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [dir]]
    : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref(); } catch {}
}

function sendFile(res, file, cache = 'no-cache') {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache });
    fs.createReadStream(file).pipe(res);
  });
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('Arquivo grande demais (máximo 500 MB).')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('corpo grande demais')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { reject(e); } });
  });
}

// Endereços que o celular consegue abrir: ignora 169.254.x.x (placa sem rede) e adaptadores
// virtuais (Hyper-V, WSL, VirtualBox, VMware, Docker...); redes de casa (192.168.x.x) primeiro.
const VIRTUAL_IF = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|bluetooth|tailscale|zerotier|hamachi/i;
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ ip: a.address, virtual: VIRTUAL_IF.test(name) });
    }
  }
  const rank = (x) => (x.virtual ? 10 : 0) + (x.ip.startsWith('192.168.') ? 0 : x.ip.startsWith('10.') ? 1 : 2);
  const real = out.filter((x) => !x.virtual);
  return (real.length ? real : out).sort((a, b) => rank(a) - rank(b)).map((x) => x.ip);
}

// ---------------- servidor do celular e da configuração ----------------
function startPhoneServer(deck, cfg, log, sourceMgr) {
  currentPort = cfg.port;
  const clients = new Set();
  const pairFails = []; // limita tentativas de PIN
  const tokenOk = (t) => typeof t === 'string' && t.length === cfg.token.length &&
    crypto.timingSafeEqual(Buffer.from(t), Buffer.from(cfg.token));

  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const c of clients) c.send(s); };
  deck.on('key', (key) => broadcast({ type: 'key', key }));
  deck.on('layout', (layout) => broadcast({ type: 'layout', ...layout }));
  deck.on('feedback', (f) => broadcast({ type: 'feedback', ...f }));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const local = trustedLocal(req);
    try {
      // --- app do celular (público; a conexão exige token) ---
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendFile(res, path.join(PUBLIC, 'mobile', 'index.html'));
      if (req.method === 'GET' && ['/app.js', '/app.css', '/manifest.webmanifest', '/icon.svg'].includes(p)) return sendFile(res, path.join(PUBLIC, 'mobile', p.slice(1)));

      if (req.method === 'POST' && p === '/api/pair') {
        const now = Date.now();
        while (pairFails.length && now - pairFails[0] > 60000) pairFails.shift();
        if (pairFails.length >= 5) return sendJSON(res, 429, { error: 'Muitas tentativas. Aguarde 1 minuto.' });
        const body = await readBody(req);
        if (String(body.pin || '') === cfg.pin) return sendJSON(res, 200, { token: cfg.token });
        pairFails.push(now);
        return sendJSON(res, 403, { error: 'PIN incorreto' });
      }

      if (req.method === 'GET' && p.startsWith('/asset/')) {
        if (!local && !tokenOk(url.searchParams.get('t'))) { res.writeHead(403); return res.end(); }
        const m = /^\/asset\/(\d+)\/(.+)$/.exec(p);
        const plugin = m && deck.plugins[Number(m[1])];
        const file = plugin && safeJoin(plugin.dir, decodeURIComponent(m[2]));
        if (!file) { res.writeHead(404); return res.end(); }
        return sendFile(res, file, 'max-age=3600');
      }

      // --- configuração: só a partir do próprio PC ---
      if (p === '/config' || p === '/config.js' || p === '/qr.js' || p.startsWith('/api/')) {
        if (!local) { res.writeHead(403); return res.end('Configuração disponível só no próprio PC.'); }
        // Envio do arquivo do plugin: application/octet-stream (como JSON, o navegador não deixa
        // outro site mandar esse tipo sem permissão, e o Origin já é conferido em trustedLocal).
        if (sourceMgr && req.method === 'POST' && p === '/api/myplugins/install') {
          if (!/^application\/octet-stream/i.test(req.headers['content-type'] || '')) return sendJSON(res, 415, { error: 'use application/octet-stream' });
          return sendJSON(res, 200, await sourceMgr.install(await readRaw(req, 500 * 1024 * 1024)));
        }
        if (req.method === 'POST' && !/^application\/json/i.test(req.headers['content-type'] || '')) {
          return sendJSON(res, 415, { error: 'use application/json' });
        }
        if (req.method === 'POST' && p === '/api/open-plugins') {
          openFolder(cfg.userPlugins);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/shutdown') {
          sendJSON(res, 200, { ok: true });
          return setTimeout(() => deck.emit('shutdown-request'), 50);
        }
        if (p === '/config') return sendFile(res, path.join(PUBLIC, 'config', 'index.html'));
        if (p === '/config.js') return sendFile(res, path.join(PUBLIC, 'config', 'config.js'));
        if (p === '/qr.js') return sendFile(res, path.join(PUBLIC, 'config', 'qr.js'));
        if (req.method === 'GET' && p === '/api/state') {
          return sendJSON(res, 200, {
            token: cfg.token, pin: cfg.pin, port: cfg.port,
            urls: lanAddresses().map((ip) => `http://${ip}${phonePort()}/`),
            localName: cfg.mdnsName ? `http://${cfg.mdnsName}.local${phonePort()}/` : null,
            port80: web.port80,
            layout: deck.layout(), plugins: deck.actionList(),
            profileKeys: Object.fromEntries(Object.entries(deck.keys()).map(([id, k]) => [id, {
              action: k.action, title: k.title,
              states: (deck.actions.get(k.action) || { states: [{}] }).states.length,
              icons: k.icons || [], lockIcon: !!k.lockIcon, style: k.style || {},
              pi: deck.piContext(id) ? `http://127.0.0.1:${cfg.pluginPortLive || cfg.pluginPort}/pi/${k.context}` : null,
            }])),
          });
        }
        if (req.method === 'POST' && p === '/api/page') {
          const b = await readBody(req);
          deck.setPage(Number(b.page));
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/page/add') {
          const page = deck.addPage();
          deck.setPage(page);
          return sendJSON(res, 200, { ok: true, page });
        }
        if (req.method === 'POST' && p === '/api/page/remove') {
          const b = await readBody(req);
          deck.removePage(Number(b.page));
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/key') {
          const b = await readBody(req);
          deck.assignKey(String(b.id), b.action || null);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/title') {
          const b = await readBody(req);
          deck.setTitle(String(b.id), b.title);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/grid') {
          const b = await readBody(req);
          deck.setGrid(Number(b.cols), Number(b.rows));
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/reload') {
          deck.applyPluginDirs(deck.pluginDirs);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/move') {
          const b = await readBody(req);
          const toPage = b.toPage == null ? deck.page : Number(b.toPage);
          deck.moveKey(String(b.from), String(b.to), toPage);
          return sendJSON(res, 200, { ok: true });
        }
        if (p === '/api/autostart') {
          const autostart = require('./autostart');
          if (req.method === 'GET') return sendJSON(res, 200, await autostart.status());
          const b = await readBody(req);
          return sendJSON(res, 200, await autostart.set(!!b.enabled));
        }
        if (req.method === 'POST' && p === '/api/style') {
          const b = await readBody(req);
          const { id, ...patch } = b;
          deck.setStyle(String(id), patch);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/api/icon') {
          const b = await readBody(req, 2 * 1024 * 1024);
          deck.setIcon(String(b.id), b.state === 'all' ? 'all' : Number(b.state), b.image, b.lock);
          return sendJSON(res, 200, { ok: true });
        }
        if (sourceMgr && req.method === 'GET' && p === '/api/sources') return sendJSON(res, 200, await sourceMgr.list());
        if (sourceMgr && req.method === 'POST' && p === '/api/sources/use') {
          const b = await readBody(req);
          sourceMgr.setUse(String(b.path), b.plugin == null ? null : String(b.plugin), !!b.use);
          return sendJSON(res, 200, { ok: true });
        }
        if (sourceMgr && req.method === 'POST' && p === '/api/sources/copy') {
          const b = await readBody(req);
          if (b.plugin) return sendJSON(res, 200, await sourceMgr.copyOne(String(b.path), String(b.plugin)));
          return sendJSON(res, 200, await sourceMgr.copy(String(b.path)));
        }
        if (sourceMgr && req.method === 'GET' && p === '/api/myplugins') return sendJSON(res, 200, sourceMgr.mine());
        // Loja de plugins (catálogo aberto do OpenAction/OpenDeck).
        if (sourceMgr && req.method === 'GET' && p === '/api/store') return sendJSON(res, 200, await sourceMgr.storeList(url.searchParams.get('refresh') === '1'));
        if (sourceMgr && req.method === 'POST' && p === '/api/store/install') {
          const b = await readBody(req);
          return sendJSON(res, 200, await sourceMgr.storeInstall(String(b.id)));
        }
        // Plugins baixados (pasta Downloads): lista, instalar, ignorar, ligar/desligar o aviso.
        if (sourceMgr && req.method === 'GET' && p === '/api/downloads') return sendJSON(res, 200, sourceMgr.downloads());
        if (sourceMgr && req.method === 'POST' && p === '/api/downloads/install') {
          const b = await readBody(req);
          return sendJSON(res, 200, await sourceMgr.installDownload(String(b.id)));
        }
        if (sourceMgr && req.method === 'POST' && p === '/api/downloads/dismiss') {
          const b = await readBody(req);
          return sendJSON(res, 200, sourceMgr.dismissDownload(String(b.id)));
        }
        if (sourceMgr && req.method === 'POST' && p === '/api/downloads/watch') {
          const b = await readBody(req);
          return sendJSON(res, 200, sourceMgr.setWatchDownloads(!!b.on));
        }
        if (sourceMgr && req.method === 'POST' && p === '/api/myplugins/delete') {
          const b = await readBody(req);
          return sendJSON(res, 200, await sourceMgr.remove(String(b.folder)));
        }
        if (sourceMgr && req.method === 'POST' && p === '/api/sources/rescan') {
          await sourceMgr.rescan();
          return sendJSON(res, 200, { ok: true });
        }
      }
      res.writeHead(404); res.end('not found');
    } catch (e) {
      sendJSON(res, 400, { error: e.message });
    }
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws' || (!tokenOk(url.searchParams.get('t')) && !trustedLocal(req))) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const conn = acceptUpgrade(req, socket);
    if (!conn) return;
    clients.add(conn);
    conn.send({ type: 'layout', ...deck.layout() });
    conn.on('message', (text) => {
      let m; try { m = JSON.parse(text); } catch { return; }
      if (m.type === 'press') deck.press(String(m.id));
      else if (m.type === 'release') deck.release(String(m.id));
      else if (m.type === 'page') deck.setPage(Number(m.page));
      else if (m.type === 'ping') conn.send({ type: 'pong' });
    });
    conn.on('close', () => clients.delete(conn));
  });

  // Porta 80 (padrão da web): o celular abre http://192.168.x.x/ ou http://fbtdeck.local/ sem ":3900".
  // É opcional: se outro programa usar a porta 80, tudo continua funcionando na porta normal.
  const extra = Number(cfg.webPort === undefined ? 80 : cfg.webPort);
  const writeStatus = () => {
    try {
      fs.writeFileSync(path.join(cfg.dataDir, 'status.json'), JSON.stringify({ port: cfg.port, port80: web.port80, phonePort: web.port80 ? 80 : cfg.port }));
    } catch {}
  };
  const announce = () => {
    writeStatus();
    log(`Config no PC:   http://127.0.0.1:${cfg.port}/config`);
    for (const ip of lanAddresses()) log(`No celular:     http://${ip}${phonePort()}/   (PIN ${cfg.pin})`);
    if (cfg.mdnsName) log(`Também em:      http://${cfg.mdnsName}.local${phonePort()}/   (iPhone, Windows e Mac; o navegador do Android não abre endereços .local)`);
  };

  server.on('error', (e) => fatal(log, e, cfg.port));
  server.listen(cfg.port, cfg.bind || '0.0.0.0', () => {
    if (!extra || extra === cfg.port) return announce();
    const s80 = http.createServer(server.listeners('request')[0]);
    s80.on('upgrade', server.listeners('upgrade')[0]);
    s80.once('error', (e) => {
      log(`Porta ${extra} indisponível (${e.code || e.message}); o celular usa a porta ${cfg.port}.`);
      announce();
    });
    s80.listen(extra, cfg.bind || '0.0.0.0', () => { web.port80 = true; announce(); });
  });
  return server;
}

// Estado do servidor do celular (se a porta 80 está ativa).
const web = { port80: false };
function phonePort() { return web.port80 ? '' : `:${currentPort}`; }
let currentPort = 3900;

// ---------------- servidor local dos plugins (+ runner de plugins HTML) ----------------
const PLUGIN_PORT_FALLBACK = 39196;
function startPluginServer(deck, cfg, log) {
  let runner = null;          // conexão do navegador headless
  let browser = null;         // processo do navegador
  let stopping = false;
  const pendingHtml = new Map(); // regId -> mensagem de load

  deck.on('html-unload', ({ plugin }) => {
    for (const [id, m] of pendingHtml) if (m.plugin === plugin.uuid) pendingHtml.delete(id);
    if (runner) runner.send({ type: 'unload', plugin: plugin.uuid });
  });

  deck.on('html-load', ({ regId, plugin }) => {
    for (const [id, m] of pendingHtml) if (m.plugin === plugin.uuid) pendingHtml.delete(id);
    const msg = { type: 'load', regId, plugin: plugin.uuid, src: `/html/${regId}` };
    pendingHtml.set(regId, msg);
    if (runner) runner.send(msg);
    else ensureBrowser();
  });

  function ensureBrowser() {
    if (browser) return;
    const exe = findBrowser(cfg.browserPath);
    if (!exe) { log('Nenhum Chrome/Edge encontrado: plugins HTML não vão rodar (defina "browserPath" no config.json).'); return; }
    const profile = path.join(cfg.dataDir, 'browser-profile');
    const args = [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-gpu', '--mute-audio', '--disable-background-networking', '--disable-sync',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      '--password-store=basic', '--use-mock-keychain', '--disable-dev-shm-usage',
      '--disable-features=Translate,MediaRouter,OptimizationHints',
      `--user-data-dir=${profile}`, `http://127.0.0.1:${cfg.pluginPortLive || cfg.pluginPort}/__runner`,
    ];
    if (process.env.FBTDECK_BROWSER_NO_SANDBOX === '1' || (process.platform === 'linux' && process.getuid && process.getuid() === 0)) args.unshift('--no-sandbox');
    log(`Iniciando navegador headless para plugins HTML: ${exe}`);
    const debug = process.env.FBTDECK_BROWSER_LOG === '1';
    browser = spawn(exe, args, { stdio: debug ? ['ignore', 'pipe', 'pipe'] : 'ignore', windowsHide: true });
    if (debug) for (const s of [browser.stdout, browser.stderr]) s.on('data', (d) => log(`[navegador] ${String(d).trimEnd()}`));
    // Vigia: se o navegador abrir mas não carregar a página dos plugins, reinicia ele.
    const proc = browser;
    setTimeout(() => {
      if (browser === proc && !runner && !stopping) {
        log('Navegador headless não respondeu em 15 s; reiniciando');
        try { proc.kill(); } catch {}
      }
    }, 15000);
    browser.on('exit', () => {
      if (browser !== proc) return;
      browser = null; runner = null;
      if (!stopping && pendingHtml.size) setTimeout(ensureBrowser, 3000); // reabre se cair
    });
    browser.on('error', (e) => { log(`Navegador: ${e.message}`); browser = null; });
  }

  const server = http.createServer((req, res) => {
    if (!isLoopback(req) || !hostIsLocal(req)) { res.writeHead(403); return res.end(); }
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/__runner') return sendFile(res, path.join(PUBLIC, 'runner.html'));

    // Página do plugin HTML com o "boot" que o software da Elgato faria.
    let m = /^\/html\/([0-9A-F]{32})$/.exec(p);
    if (m) {
      const b = deck.htmlBoot(m[1]);
      if (!b) { res.writeHead(404); return res.end(); }
      return serveBooted(res, b.plugin, b.file, `${b.port},${JSON.stringify(b.regId)},'registerPlugin',${JSON.stringify(b.info)}`);
    }
    // Property Inspector (aberto num iframe da página de configuração).
    m = /^\/pi\/([0-9A-F]{32})$/.exec(p);
    if (m) {
      const b = deck.piBoot(m[1]);
      if (!b) { res.writeHead(404); return res.end('Property Inspector indisponível'); }
      return serveBooted(res, b.plugin, b.file,
        `${b.port},${JSON.stringify(b.context)},'registerPropertyInspector',${JSON.stringify(b.info)},${JSON.stringify(b.actionInfo)}`, b.html);
    }
    m = /^\/pfile\/(\d+)\/(.+)$/.exec(p);
    if (m) {
      const plugin = deck.plugins[Number(m[1])];
      const file = plugin && safeJoin(plugin.dir, decodeURIComponent(m[2]));
      if (!file) { res.writeHead(404); return res.end(); }
      return sendFile(res, file);
    }
    res.writeHead(404); res.end();
  });

  server.on('upgrade', (req, socket) => {
    if (!isLoopback(req) || !hostIsLocal(req)) return socket.destroy();
    const url = new URL(req.url, 'http://x');
    const conn = acceptUpgrade(req, socket);
    if (!conn) return;
    if (url.pathname === '/__runner') {
      if (runner) runner.close();
      runner = conn;
      log('Navegador headless pronto');
      for (const msg of pendingHtml.values()) conn.send(msg);
      conn.on('close', () => { if (runner === conn) runner = null; });
      return;
    }
    deck.attachPluginSocket(conn);
  });

  // Se a porta estiver ocupada (ex.: o programa da Elgato usa a 28196), tenta outras sozinho.
  // A porta é só interna (plugins ↔ FBT Deck), então qualquer uma livre serve.
  const wanted = cfg.pluginPort;
  const tries = [...new Set([wanted, ...Array.from({ length: 10 }, (_, i) => PLUGIN_PORT_FALLBACK + i), 0])];
  const ready = new Promise((resolve) => {
    const attempt = (i) => {
      const onErr = (e) => {
        server.off('listening', onOk);
        if (e.code === 'EADDRINUSE' || e.code === 'EACCES') {
          if (i + 1 < tries.length) return attempt(i + 1);
        }
        fatal(log, e, tries[i]);
      };
      const onOk = () => {
        server.off('error', onErr);
        server.on('error', (e) => log(`Servidor dos plugins: ${e.message}`));
        // Porta que abriu de verdade (só nesta execução; o config.json continua com a pedida).
        cfg.pluginPortLive = server.address().port;
        if (cfg.pluginPortLive !== wanted) log(`A porta ${wanted} dos plugins está ocupada por outro programa; usando a ${cfg.pluginPortLive}.`);
        resolve(cfg.pluginPortLive);
      };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(tries[i], '127.0.0.1');
    };
    attempt(0);
  });
  return { server, ready, stop: () => { stopping = true; if (browser) browser.kill(); } };
}

function fatal(log, e, port) {
  log(e.code === 'EADDRINUSE'
    ? `ERRO: a porta ${port} já está em uso (o FBT Deck já está aberto, ou outro programa usa essa porta).`
    : `ERRO: ${e.message}`);
  process.exit(2);
}

// Serve o HTML de um plugin com <base> apontando para a pasta dele e a chamada
// connectElgatoStreamDeckSocket(...) que o software oficial faria ao carregar.
function serveBooted(res, plugin, file, callArgs, generated) {
  let html = generated;
  if (html == null) { try { html = fs.readFileSync(file, 'utf8'); } catch { res.writeHead(404); return res.end(); } }
  const relDir = path.relative(plugin.dir, path.dirname(file)).split(path.sep).filter(Boolean).map(encodeURIComponent).join('/');
  const base = `<base href="/pfile/${plugin.idx}/${relDir ? relDir + '/' : ''}">`;
  const script = `<script>window.addEventListener('load',function(){connectElgatoStreamDeckSocket(${callArgs});});</script>`;
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => h + base) : base + html;
  html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, script + '</body>') : html + script;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

// Descoberta na rede: o app Android manda "FBTDECK_DISCOVER" por broadcast UDP
// e cada host responde com nome e porta.
function startDiscovery(cfg, log) {
  const dgram = require('dgram');
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (msg.toString().trim() !== 'FBTDECK_DISCOVER') return;
    const reply = Buffer.from(JSON.stringify({ app: 'fbtdeck', name: os.hostname(), port: cfg.port }));
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => log(`Descoberta UDP desativada: ${e.message}`));
  sock.bind(cfg.discoveryPort || 3901);
  return sock;
}

function findBrowser(custom) {
  if (custom && fs.existsSync(custom)) return custom;
  const env = process.env;
  const candidates = process.platform === 'win32' ? [
    `${env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ] : [];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  if (process.platform === 'linux') {
    for (const n of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
      try { return execFileSync('which', [n]).toString().trim(); } catch {}
    }
  }
  return null;
}

module.exports = { startPhoneServer, startPluginServer, startDiscovery, lanAddresses };
