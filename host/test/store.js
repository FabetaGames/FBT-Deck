// Loja de plugins (catálogo OpenAction) com um "GitHub" falso local.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { makeZip } = require('./zip-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const manifest = (id, name, extra = {}) => JSON.stringify({ Name: name, UUID: id, Version: '1.2.0', SDKVersion: 2, CodePath: 'a.html', Actions: [{ UUID: `${id}.a`, Name: 'A', States: [{}] }], ...extra });

let PORT;
const G = () => `http://127.0.0.1:${PORT}`;
const catalog = () => ({
  // 1) oficiais
  'me.oa.counter': { name: 'Counter', author: 'oa', repository: 'https://github.com/openactionplugins/counter', description: 'oficial' },
  // 2) nativos OpenAction (ordem recomeça)
  'com.a.native': { name: 'Nativo', author: 'a', repository: 'https://github.com/aaa/native', description: 'nativo', flags: { ai_assisted: true } },
  // 3) aparelhos (recomeça)
  'st.dev.akp': { name: 'Aparelho', author: 'd', repository: 'https://github.com/0dev/opendeck-akp', description: 'device' },
  // 4) Stream Deck (recomeça)
  'com.sd.weather': { name: 'Weather', author: 'w', repository: 'https://github.com/00w/weather', description: 'tempo' },
  'com.sd.direct': { name: 'Direto', author: 'x', repository: 'https://github.com/x/direct', description: 'download_url', download_url: `${G()}/raw/direct.streamDeckPlugin` },
  'com.sd.mac': { name: 'Só Mac', author: 'm', repository: 'https://github.com/y/mac', description: 'mac' },
  'com.sd.norel': { name: 'Sem versão', author: 'n', repository: 'https://github.com/y/norel', description: 'sem release' },
  'com.sd.zapi': { name: 'Só pela API', author: 'q', repository: 'https://github.com/y/zapi', description: 'página fora do ar' },
  'com.sd.zlimit': { name: 'Limitado', author: 'q', repository: 'https://github.com/y/zlimit', description: 'limite' },
  'com.sd.evil': { name: 'Fora do GitHub', author: 'e', repository: 'https://github.com/z/evil', description: 'x', download_url: 'https://evil.example/p.streamDeckPlugin' },
});
const assets = {
  '/dl/weather-win.streamDeckPlugin': makeZip({ 'com.sd.weather.sdPlugin/manifest.json': manifest('com.sd.weather', 'Weather'), 'com.sd.weather.sdPlugin/a.html': '' }),
  '/dl/weather-mac.zip': makeZip({ 'x.sdPlugin/manifest.json': manifest('x', 'errado') }),
  '/raw/direct.streamDeckPlugin': makeZip({ 'com.sd.direct.sdPlugin/manifest.json': manifest('com.sd.direct', 'Direto') }),
  '/dl/api.streamDeckPlugin': makeZip({ 'com.sd.zapi.sdPlugin/manifest.json': manifest('com.sd.zapi', 'Só pela API') }),
  '/dl/mac.streamDeckPlugin': makeZip({ 'com.sd.mac.sdPlugin/manifest.json': manifest('com.sd.mac', 'Só Mac', { OS: [{ Platform: 'mac', MinimumVersion: '10.15' }] }) }),
};
let apiHits = 0;
// Página normal de Releases (sem limite por hora): /web/dono/repo/releases/latest → .../tag/X
const webRel = { '00w/weather': ['v1.2.0', ['weather-mac.zip', 'weather-win.streamDeckPlugin']], 'y/mac': ['v1', ['mac.streamDeckPlugin']] };
const gh = http.createServer((req, res) => {
  const u = req.url;
  let w = /^\/web\/([^/]+)\/([^/]+)\/releases\/(latest|tag\/[^/]+|expanded_assets\/[^/]+|download\/[^/]+\/(.+))$/.exec(u);
  if (w) {
    const key = `${w[1]}/${w[2]}`;
    if (key === 'y/zapi') { res.writeHead(500); return res.end(); }
    if (key === 'y/zlimit') { res.writeHead(429); return res.end(); }
    if (key === 'y/norel' && w[3] === 'latest') { res.writeHead(302, { Location: `/web/${key}/releases` }); return res.end(); }
    const rel = webRel[key];
    if (!rel) { res.writeHead(404); return res.end(); }
    if (w[3] === 'latest') { res.writeHead(302, { Location: `/web/${key}/releases/tag/${rel[0]}` }); return res.end(); }
    if (w[3].startsWith('tag/')) return res.end('<html>release</html>');
    if (w[3].startsWith('expanded_assets/')) return res.end(rel[1].map((n) => `<a href="/${key}/releases/download/${rel[0]}/${encodeURIComponent(n)}" rel="nofollow">${n}</a>`).join('\n'));
    const file = { 'weather-win.streamDeckPlugin': '/dl/weather-win.streamDeckPlugin', 'weather-mac.zip': '/dl/weather-mac.zip', 'mac.streamDeckPlugin': '/dl/mac.streamDeckPlugin' }[decodeURIComponent(w[4])];
    return res.end(assets[file]);
  }
  if (u === '/web/y/norel/releases') return res.end('<html>sem releases</html>');
  if (u === '/catalogue.json') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(catalog())); }
  let m = /^\/api\/repos\/([^/]+)\/([^/]+)\/releases\/latest$/.exec(u);
  if (m) {
    apiHits++;
    const rels = {
      '00w/weather': { tag_name: 'v1.2.0', assets: [{ name: 'weather-mac.zip', browser_download_url: `${G()}/dl/weather-mac.zip` }, { name: 'weather-win.streamDeckPlugin', browser_download_url: `${G()}/dl/weather-win.streamDeckPlugin` }] },
      'y/mac': { tag_name: 'v1', assets: [{ name: 'mac.streamDeckPlugin', browser_download_url: `${G()}/dl/mac.streamDeckPlugin` }] },
      'y/zapi': { tag_name: 'v3', assets: [{ name: 'api.streamDeckPlugin', browser_download_url: `${G()}/dl/api.streamDeckPlugin` }] },
    };
    if (`${m[1]}/${m[2]}` === 'y/zlimit') { res.writeHead(403); return res.end('{}'); }
    const r = rels[`${m[1]}/${m[2]}`];
    if (!r) { res.writeHead(404); return res.end('{}'); }
    return res.end(JSON.stringify(r));
  }
  if (u === '/redir') { res.writeHead(302, { Location: 'https://evil.example/x' }); return res.end(); }
  if (assets[u]) return res.end(assets[u]);
  res.writeHead(404); res.end();
});

gh.listen(0, '127.0.0.1', () => {
  PORT = gh.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-store-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ webPort: 0 }));
  const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
    env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'n'), FBTDECK_DOWNLOADS: path.join(dataDir, 'n'),
      FBTDECK_STORE_CATALOG: `${G()}/catalogue.json`, FBTDECK_STORE_ICONS: `${G()}/icons/`, FBTDECK_GITHUB_API: `${G()}/api`, FBTDECK_GITHUB_WEB: `${G()}/web`, FBTDECK_STORE_HOSTS: `127.0.0.1:${PORT}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  host.stdout.on('data', (d) => process.stdout.write(d));
  const BASE = 'http://127.0.0.1:3900';
  const get = async (p) => { const r = await fetch(BASE + p); return { status: r.status, j: await r.json() }; };
  const post = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json() }; };

  (async () => {
    await sleep(1500);
    let r = await get('/api/store');
    ok(r.status === 200 && r.j.items.length === 9, 'loja lista o catálogo (sem os plugins de aparelho)');
    const by = (id) => r.j.items.find((x) => x.id === id);
    ok(by('me.oa.counter').kind === 'openaction' && by('com.a.native').kind === 'openaction' && by('com.sd.weather').kind === 'streamdeck', 'separa plugins de Stream Deck dos feitos para o OpenDeck');
    ok(!by('st.dev.akp'), 'plugin de suporte a aparelho não aparece');
    ok(by('com.a.native').ai === true && by('com.sd.weather').icon === `${G()}/icons/com.sd.weather.png`, 'marca "feito com IA" e monta o ícone');
    ok(by('com.sd.weather').installed === false, 'ainda não instalado');

    r = await post('/api/store/install', { id: 'com.sd.weather' });
    ok(r.status === 200 && r.j.folder === 'com.sd.weather.sdPlugin' && fs.existsSync(path.join(dataDir, 'plugins', 'com.sd.weather.sdPlugin', 'a.html')), 'Instalar baixa a última versão do GitHub (prefere o .streamDeckPlugin de Windows)');
    ok(apiHits === 0, 'achou a versão pela página de Releases, sem gastar o limite da API do GitHub');
    ok((await get('/api/store')).j.items.find((x) => x.id === 'com.sd.weather').installed, 'depois aparece como instalado');
    ok((await get('/api/state')).j.plugins.some((p) => p.actions.some((a) => a.uuid === 'com.sd.weather.a')), 'ações aparecem na aba Ações');

    r = await post('/api/store/install', { id: 'com.sd.direct' });
    ok(r.status === 200 && r.j.folder === 'com.sd.direct.sdPlugin', 'plugin com download_url no catálogo instala direto');

    r = await post('/api/store/install', { id: 'com.sd.norel' });
    ok(r.status === 400 && /Releases vazio/.test(r.j.error), 'sem versão publicada: mensagem clara');
    r = await post('/api/store/install', { id: 'com.sd.zapi' });
    ok(r.status === 200 && r.j.folder === 'com.sd.zapi.sdPlugin' && apiHits === 1, 'página de Releases fora do ar: usa a API como plano B');
    r = await post('/api/store/install', { id: 'com.sd.zlimit' });
    ok(r.status === 400 && /limitou/.test(r.j.error), 'página e API limitadas: explica o limite');
    r = await post('/api/store/install', { id: 'com.sd.evil' });
    ok(r.status === 400 && /não permitido/.test(r.j.error), 'download fora do GitHub é recusado');
    r = await post('/api/store/install', { id: 'nao.existe' });
    ok(r.status === 400 && /catálogo/.test(r.j.error), 'id fora do catálogo é recusado');
    r = await post('/api/store/install', { id: 'com.sd.mac' });
    if (process.platform === 'win32') ok(r.status === 400 && /Windows/.test(r.j.error), 'plugin só de Mac é recusado no Windows');
    else ok(r.status === 200 || r.status === 400, 'plugin só de Mac (verificação de Windows só roda no Windows)');

    const hits = apiHits;
    gh.close(); gh.closeAllConnections && gh.closeAllConnections();
    r = await get('/api/store');
    ok(r.status === 200 && r.j.items.length === 9 && apiHits === hits, 'sem internet, a loja usa a última lista baixada');
    r = await post('/api/store/install', { id: 'com.sd.weather' });
    ok(r.status === 400 && /conexão|internet/i.test(r.j.error), 'sem internet: Instalar explica o problema');
    const x = await fetch(BASE + '/api/store/install', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{"id":"com.sd.weather"}' });
    ok(x.status === 403, 'outro site não consegue mandar instalar');

    host.kill('SIGTERM');
    console.log(fails ? `\n${fails} falha(s)` : '\nLoja: tudo certo');
    setTimeout(() => process.exit(fails ? 1 : 0), 500);
  })().catch((e) => { console.error(e); host.kill(); process.exit(1); });
});
