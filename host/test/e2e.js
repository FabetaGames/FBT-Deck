// Teste ponta a ponta: sobe o host com dados temporários e simula o celular e o Property Inspector.
// Uso: npm test   (precisa de Chrome/Edge instalado para o teste do plugin HTML)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const BASE = 'http://127.0.0.1:3900';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-test-'));

// Pastas falsas de "outros Stream Decks" para testar a busca e a cópia.
const scanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-scan-'));
const elgatoDir = path.join(scanRoot, 'Elgato', 'StreamDeck', 'Plugins');
const fake = path.join(elgatoDir, 'com.fake.vendor.sdPlugin');
fs.mkdirSync(path.join(fake, 'bin'), { recursive: true });
fs.writeFileSync(path.join(fake, 'manifest.json'), JSON.stringify({
  Name: 'Plugin de outro Stream Deck', UUID: 'com.fake.vendor', Version: '1.0', CodePath: 'bin/p.js', SDKVersion: 2,
  Actions: [{ UUID: 'com.fake.vendor.act', Name: 'Ação externa', States: [{}] }],
}));
fs.writeFileSync(path.join(fake, 'bin', 'p.js'), `
const a = (n) => process.argv[process.argv.indexOf(n) + 1];
const ws = new WebSocket('ws://127.0.0.1:' + a('-port'));
ws.onopen = () => ws.send(JSON.stringify({ event: a('-registerEvent'), uuid: a('-pluginUUID') }));
ws.onmessage = (e) => { const m = JSON.parse(e.data);
  if (m.event === 'willAppear') ws.send(JSON.stringify({ event: 'setTitle', context: m.context, payload: { title: 'Externo:' + __dirname.includes('fbtdeck-scan') } })); };
ws.onclose = () => process.exit(0);`);
const two = path.join(elgatoDir, 'com.fake.two.sdPlugin');
fs.mkdirSync(two, { recursive: true });
fs.writeFileSync(path.join(two, 'manifest.json'), JSON.stringify({
  Name: 'Segundo plugin', UUID: 'com.fake.two', Version: '2.1', SDKVersion: 2, Actions: [{ UUID: 'com.fake.two.a', Name: 'A', States: [{}] }],
}));
fs.mkdirSync(path.join(scanRoot, 'Ulanzi', 'UlanziStudio', 'Plugins', 'com.x.ulanziPlugin'), { recursive: true });
fs.mkdirSync(path.join(scanRoot, 'node_modules', 'ignorar.sdPlugin'), { recursive: true }); // deve ser pulada

// Porta dos plugins: config antiga com a 28196 (a mesma do programa da Elgato) deve passar para a
// 39196; e com a 39196 ocupada por outro programa, o FBT Deck tem que usar outra livre sozinho.
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ pluginPort: 28196 }));
const blocker = require('net').createServer().listen(39196, '127.0.0.1');
const PPORT = 39197;

let host;
blocker.on('listening', () => {
  host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
    env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: scanRoot }, stdio: 'inherit',
  });
});
let cfg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FALHA') + ' ' + msg); if (!cond) fails++; };

(async () => {
  await sleep(1500);
  cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  ok(cfg.pluginPort === 39196, 'porta antiga dos plugins (28196, a mesma da Elgato) passa para a 39196');
  ok((await post('/api/pair', { pin: '999999' === cfg.pin ? '111111' : '999999' })).status === 403, 'PIN errado recusado');
  const pr = await post('/api/pair', { pin: cfg.pin });
  const { token } = await pr.json();
  ok(token === cfg.token, 'PIN certo devolve token');

  for (const [id, action] of [['0,0', 'com.fbtdeck.demo.counter'], ['1,0', 'com.fbtdeck.demo.toggle'], ['2,0', 'com.fbtdeck.clock.time']])
    ok((await post('/api/key', { id, action })).ok, `atribui ${action} em ${id}`);

  const keys = {};
  const msgs = [];
  const ws = new WebSocket(`ws://127.0.0.1:3900/ws?t=${token}`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.type === 'layout') m.keys.forEach((k) => (keys[k.id] = k));
    if (m.type === 'key') keys[m.key.id] = m.key;
  };
  await new Promise((r) => (ws.onopen = r));
  await sleep(1500);
  ok(msgs[0].type === 'layout' && msgs[0].cols === 5, 'recebe layout 5x3');
  const counterImg = () => decodeURIComponent(keys['0,0'].image || '');
  ok(/>0<\/text>/.test(counterImg()), 'contador desenhou 0 (setImage do plugin Node)');
  ok(keys['0,0'].title === 'Contador', 'setTitle chegou');

  ws.send(JSON.stringify({ type: 'press', id: '0,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  await sleep(400);
  ok(/>1<\/text>/.test(counterImg()), 'toque incrementa o contador para 1');

  ok(keys['1,0'].title === 'OFF' && keys['1,0'].image.startsWith('/asset/'), 'toggle começa OFF com imagem do manifest');
  ws.send(JSON.stringify({ type: 'press', id: '1,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '1,0' }));
  await sleep(300);
  ok(keys['1,0'].title === 'ON' && /toggle-on/.test(keys['1,0'].image), 'estado automático alterna para ON');

  const a = await fetch(BASE + keys['1,0'].image + '?t=' + token);
  ok(a.status === 200 && a.headers.get('content-type') === 'image/svg+xml', 'asset servido com token');
  const trav = await fetch(BASE + '/asset/0/..%2F..%2Fhost.js?t=' + token);
  ok(trav.status === 404, 'path traversal bloqueado');

  // Plugin HTML (precisa de Chrome/Edge)
  // O navegador headless pode demorar para abrir (ex.: no CI). O host reinicia o navegador se ele
  // travar em 15 s, então espera até 45 s.
  const clockOf = () => decodeURIComponent(keys['2,0'].image || '');
  for (let i = 0; i < 180 && !/\d\d:\d\d:\d\d/.test(clockOf()); i++) await sleep(250);
  const clock = clockOf();
  ok(/\d\d:\d\d:\d\d/.test(clock), 'relógio HTML atualizando via navegador headless: ' + (clock.match(/\d\d:\d\d:\d\d/) || ['nada'])[0]);
  const before = clock;
  await sleep(1500);
  ok(decodeURIComponent(keys['2,0'].image) !== before, 'relógio mudou após 1,5 s');

  ws.send(JSON.stringify({ type: 'press', id: '2,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '2,0' }));
  await sleep(300);
  ok(msgs.some((m) => m.type === 'feedback' && m.id === '2,0' && m.kind === 'ok'), 'showOk vira feedback no celular');

  ok((await post('/api/grid', { cols: 4, rows: 2 })).ok, 'muda grade para 4x2');
  await sleep(300);
  ok(msgs.some((m) => m.type === 'layout' && m.cols === 4 && m.rows === 2 && m.keys.length === 8), 'celular recebe novo layout');

  // ---------- páginas ----------
  ok((await post('/api/page/add', {})).ok, 'cria página 2');
  await sleep(300);
  ok(msgs.some((m) => m.type === 'layout' && m.pages === 2 && m.page === 1), 'celular vai para a página 2');
  ok((await post('/api/key', { id: '0,0', action: 'fbtdeck.builtin.prev' })).ok, 'ação interna "página anterior" na página 2');
  await sleep(200);
  ws.send(JSON.stringify({ type: 'press', id: '0,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  await sleep(500);
  ok(msgs.filter((m) => m.type === 'layout').pop().page === 0, 'tecla interna volta para a página 1');
  ok(/>1<\/text>/.test(counterImg()), 'contador reaparece (willAppear de novo) com valor 1');
  ws.send(JSON.stringify({ type: 'page', page: 1 }));
  await sleep(300);
  ok(msgs.filter((m) => m.type === 'layout').pop().page === 1, 'celular troca de página pelo pager');
  ws.send(JSON.stringify({ type: 'page', page: 0 }));
  await sleep(300);

  // ---------- Property Inspector ----------
  const st = await (await fetch(BASE + '/api/state')).json();
  const piUrl = st.profileKeys['0,0'].pi;
  ok(new RegExp(`^http://127\\.0\\.0\\.1:${PPORT}/pi/[0-9A-F]{32}$`).test(piUrl || ''), `contador tem Property Inspector (na porta livre ${PPORT})`);
  ok(st.profileKeys['1,0'].pi === null, 'toggle não tem Property Inspector');
  const piHtml = await (await fetch(piUrl)).text();
  ok(piHtml.includes("'registerPropertyInspector'") && piHtml.includes('<base href="/pfile/'), 'HTML do PI recebe o boot injetado');
  const ctx = piUrl.split('/').pop();
  const piMsgs = [];
  const pi = new WebSocket(`ws://127.0.0.1:${PPORT}`);
  pi.onmessage = (e) => piMsgs.push(JSON.parse(e.data));
  await new Promise((r) => (pi.onopen = r));
  pi.send(JSON.stringify({ event: 'registerPropertyInspector', uuid: ctx }));
  pi.send(JSON.stringify({ event: 'getSettings', context: ctx }));
  await sleep(300);
  ok(piMsgs.some((m) => m.event === 'didReceiveSettings' && m.payload.settings.count === 1), 'PI lê settings atuais (count 1)');
  pi.send(JSON.stringify({ event: 'setSettings', context: ctx, payload: { count: 5, step: 3 } }));
  await sleep(300);
  ok(/>5<\/text>/.test(counterImg()), 'PI mudou settings e o plugin redesenhou (5)');
  ws.send(JSON.stringify({ type: 'press', id: '0,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  await sleep(300);
  ok(/>8<\/text>/.test(counterImg()), 'novo passo do PI vale no toque (5+3=8)');
  ok(piMsgs.some((m) => m.event === 'didReceiveSettings' && m.payload.settings.count === 8), 'PI recebe as settings que o plugin salvou');
  pi.send(JSON.stringify({ event: 'sendToPlugin', action: 'com.fbtdeck.demo.counter', context: ctx, payload: { reset: true } }));
  await sleep(300);
  ok(/>0<\/text>/.test(counterImg()), 'sendToPlugin (zerar) chega ao plugin');
  pi.close();

  ok((await post('/api/key', { id: '3,0', action: 'fbtdeck.builtin.page' })).ok, 'ação interna "ir para página"');
  await sleep(200);
  ok(keys['3,0'].title === 'Página 1', 'título padrão "Página 1"');
  const st2 = await (await fetch(BASE + '/api/state')).json();
  const ctx2 = st2.profileKeys['3,0'].pi.split('/').pop();
  const pi2 = new WebSocket(`ws://127.0.0.1:${PPORT}`);
  await new Promise((r) => (pi2.onopen = r));
  pi2.send(JSON.stringify({ event: 'registerPropertyInspector', uuid: ctx2 }));
  pi2.send(JSON.stringify({ event: 'setSettings', context: ctx2, payload: { page: 2 } }));
  await sleep(300);
  ok(keys['3,0'].title === 'Página 2', 'PI interno muda o destino para página 2');
  ws.send(JSON.stringify({ type: 'press', id: '3,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '3,0' }));
  await sleep(300);
  ok(msgs.filter((m) => m.type === 'layout').pop().page === 1, '"ir para página 2" funciona');
  pi2.close();

  // ---------- descoberta UDP ----------
  const dgram = require('dgram');
  const u = dgram.createSocket('udp4');
  const reply = await new Promise((res) => {
    u.on('message', (m) => res(JSON.parse(m)));
    u.send('FBTDECK_DISCOVER', 3901, '127.0.0.1');
    setTimeout(() => res(null), 1500);
  });
  u.close();
  ok(reply && reply.app === 'fbtdeck' && reply.port === 3900, 'descoberta UDP responde com a porta');

  // ---------- fbtdeck.local (mDNS) ----------
  // Pergunta como um celular: multicast em 224.0.0.251:5353 (com o bit QU, para a resposta vir direto).
  const mdns = require('../src/mdns');
  const st3 = await (await fetch(BASE + '/api/state')).json();
  ok(st3.localName === (st3.port80 ? 'http://fbtdeck.local/' : 'http://fbtdeck.local:3900/'), 'configuração mostra o endereço fbtdeck.local');
  // ---------- porta 80 (endereço sem ":3900") ----------
  if (st3.port80) {
    ok(st3.urls.every((u) => !u.includes(':3900')), 'endereços do celular sem ":3900" (porta 80 ativa)');
    const page = await fetch('http://127.0.0.1/');
    ok(page.status === 200 && (await page.text()).includes('Parear com o PC'), 'app do celular abre em http://IP/ (porta 80)');
    const ws80 = new WebSocket(`ws://127.0.0.1/ws?t=${token}`);
    const lay80 = await new Promise((r) => { ws80.onmessage = (e) => r(JSON.parse(e.data)); setTimeout(() => r(null), 2000); });
    ws80.close();
    ok(lay80 && lay80.type === 'layout', 'celular conecta pela porta 80');
    const status = JSON.parse(fs.readFileSync(path.join(dataDir, 'status.json'), 'utf8'));
    ok(status.phonePort === 80, 'status.json avisa o app da bandeja que a porta é 80');
  } else {
    console.log('(porta 80 indisponível neste ambiente: o FBT Deck seguiu na 3900)');
    ok(st3.urls.every((u) => u.includes(':3900')), 'sem a porta 80, os endereços continuam com ":3900"');
  }
  ok(st3.urls.every((u) => !u.includes('169.254.')), 'não mostra endereços 169.254 (placa sem rede)');
  if (st3.urls.length) {
    const lanIp = new URL(st3.urls[0]).hostname;
    const q = Buffer.concat([Buffer.from([0x12, 0x34, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), mdns.encodeName('fbtdeck.local'), Buffer.from([0, 1, 0x80, 1])]);
    const md = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    await new Promise((r) => md.bind(0, r));
    try { md.setMulticastLoopback(true); md.setMulticastInterface(lanIp); } catch {}
    const mdReply = await new Promise((res) => {
      md.on('message', (m) => { if (m.length > 12 && (m.readUInt16BE(2) & 0x8000)) res(m); });
      const timers = [];
      const ask = () => { try { md.send(q, 5353, '224.0.0.251'); } catch {} };
      ask(); timers.push(setTimeout(ask, 500), setTimeout(ask, 1000));
      timers.push(setTimeout(() => res(null), 3000));
      md.once('close', () => timers.forEach(clearTimeout));
    });
    md.close();
    const ip = mdReply ? [...mdReply.subarray(mdReply.length - 4)].join('.') : '';
    ok(!!mdReply, 'responde fbtdeck.local por multicast, como o celular pergunta (mDNS)');
    ok(ip !== '' && st3.urls.some((u) => new URL(u).hostname === ip), 'fbtdeck.local aponta para o IP do PC: ' + ip);
  } else console.log('(sem rede local neste ambiente: teste do mDNS pulado)');

  // ---------- segurança local ----------
  const raw = (method, p, headers, body) => new Promise((resolve) => {
    const r = require('http').request({ host: '127.0.0.1', port: 3900, path: p, method, headers }, (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', () => resolve(0));
    r.end(body);
  });
  ok(await raw('GET', '/api/state', { Host: 'evil.example:3900' }) === 403, 'DNS rebinding bloqueado (Host estranho)');
  ok(await raw('POST', '/api/key', { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, '{"id":"0,0"}') === 403, 'POST de outro site bloqueado (Origin)');
  ok(await raw('POST', '/api/key', { 'Content-Type': 'text/plain' }, '{"id":"0,0"}') === 415, 'POST sem JSON recusado');
  const evilWs = await new Promise((resolve) => {
    const r = require('http').request({ host: '127.0.0.1', port: 3900, path: '/ws', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: 'http://evil.example' } });
    r.on('upgrade', () => resolve(101));
    r.on('response', (res) => resolve(res.statusCode));
    r.on('error', () => resolve(-1));
    r.on('close', () => resolve(-1));
    r.end();
  });
  ok(evilWs !== 101, 'WebSocket aberto por outro site sem token é recusado');

  // ---------- plugins de outros Stream Decks ----------
  const getJ = async (p) => (await fetch(BASE + p)).json();
  let src = await getJ('/api/sources');
  for (let i = 0; i < 20 && src.scanning; i++) { await sleep(250); src = await getJ('/api/sources'); }
  const el = src.items.find((i) => i.vendor === 'Elgato Stream Deck');
  const ul = src.items.find((i) => i.vendor === 'Ulanzi Studio');
  ok(el && el.sd === 2 && el.inUse === 0, 'acha a pasta da Elgato, com nenhum plugin em uso no começo');
  ok(el && el.plugins.length === 2 && el.plugins.some((p) => p.name === 'Segundo plugin' && p.version === '2.1' && !p.copied && !p.used), 'lista cada plugin da pasta (nome, versão)');
  ok(ul && ul.ulanzi === 1 && ul.sd === 0, 'acha a pasta da Ulanzi (formato próprio contado à parte)');
  ok(!src.items.some((i) => /node_modules/.test(i.path)), 'pula pastas irrelevantes (node_modules)');
  const actsOf = async () => (await getJ('/api/state')).plugins.flatMap((p) => p.actions.map((a) => a.uuid));
  const hasAct = async () => (await actsOf()).includes('com.fake.vendor.act');
  ok(!(await hasAct()) && !(await actsOf()).includes('com.fake.two.a'), 'aba Ações NÃO mostra plugins de outros Stream Decks que não foram escolhidos');

  ok((await post('/api/sources/use', { path: el.path, plugin: 'com.fake.vendor.sdPlugin', use: true })).ok, 'marca "Usar" em um plugin');
  ok(await hasAct() && !(await actsOf()).includes('com.fake.two.a'), 'só o plugin escolhido aparece na aba Ações');
  ok((await post('/api/sources/use', { path: el.path, plugin: 'nao.existe.sdPlugin', use: true })).status === 400, 'recusa "Usar" em plugin que não existe');

  ws.send(JSON.stringify({ type: 'page', page: 0 }));
  await sleep(300);
  ok((await post('/api/key', { id: '2,1', action: 'com.fake.vendor.act' })).ok, 'tecla com ação do plugin externo');
  await sleep(1200);
  ok(keys['2,1'].title === 'Externo:true', 'plugin roda direto da pasta do outro software');
  src = await getJ('/api/sources');
  ok(src.items.find((i) => i.path === el.path).plugins.find((p) => p.folder === 'com.fake.vendor.sdPlugin').usedBy === 1, 'mostra em quantos botões o plugin é usado');

  // Emprestados aparecem em "Meus plugins" com "Remover" (não apaga nada da pasta original).
  let my = await getJ('/api/myplugins');
  const lent = my.plugins.find((p) => p.uuid === 'com.fake.vendor');
  ok(lent && lent.borrowed && lent.vendor === 'Elgato Stream Deck' && lent.source === el.path && lent.usedBy === 1, 'plugin em "Usar" aparece em Meus plugins como emprestado');
  ok(!my.plugins.some((p) => p.uuid === 'com.fake.two'), 'plugin não escolhido não aparece em Meus plugins');
  ok((await post('/api/sources/use', { path: el.path, plugin: 'com.fake.vendor.sdPlugin', use: false })).ok, '"Remover" um emprestado');
  my = await getJ('/api/myplugins');
  ok(!my.plugins.some((p) => p.uuid === 'com.fake.vendor') && !(await hasAct()), 'sai de Meus plugins e da aba Ações');
  ok(fs.existsSync(path.join(fake, 'manifest.json')) && fs.existsSync(path.join(fake, 'bin', 'p.js')), 'pasta original do outro Stream Deck continua intacta');
  await post('/api/sources/use', { path: el.path, plugin: 'com.fake.vendor.sdPlugin', use: true });

  ok((await post('/api/sources/use', { path: el.path, use: true })).ok, '"Usar todos"');
  ok((await actsOf()).includes('com.fake.two.a'), 'todos os plugins da pasta aparecem');
  ok((await post('/api/sources/use', { path: el.path, use: false })).ok, '"Não usar nenhum"');
  await sleep(300);
  ok(!(await hasAct()) && !(await actsOf()).includes('com.fake.two.a'), 'nenhum aparece depois de "Não usar nenhum"');
  await post('/api/sources/use', { path: el.path, plugin: 'com.fake.vendor.sdPlugin', use: true });

  const one = await (await post('/api/sources/copy', { path: el.path, plugin: 'com.fake.vendor.sdPlugin' })).json();
  ok(one.copied === 1 && fs.existsSync(path.join(dataDir, 'plugins', 'com.fake.vendor.sdPlugin', 'manifest.json')) &&
    !fs.existsSync(path.join(dataDir, 'plugins', 'com.fake.two.sdPlugin')), 'copia só UM plugin escolhido');
  ok((await post('/api/sources/copy', { path: el.path, plugin: '../../x.sdPlugin' })).status === 400, 'recusa copiar caminho estranho');
  src = await getJ('/api/sources');
  ok(src.items.find((i) => i.path === el.path).inUse === 0 && await hasAct(), 'depois de copiar, o plugin vem da pasta do FBT Deck (sai do "Usar")');
  const cp = await (await post('/api/sources/copy', { path: el.path })).json();
  ok(cp.copied === 1 && cp.skipped === 1 && fs.existsSync(path.join(dataDir, 'plugins', 'com.fake.two.sdPlugin')), '"copiar todos" traz só o que faltava');
  ok((await actsOf()).includes('com.fake.two.a'), 'plugins copiados aparecem na aba Ações');
  src = await getJ('/api/sources');
  ok(Array.isArray(src.running), 'informa softwares de Stream Deck abertos');
  ok(src.items.find((i) => i.path === el.path).plugins.every((p) => p.copied), 'plugins copiados aparecem marcados');
  const savedCfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  ok(typeof savedCfg.sources[el.path] === 'object' && Array.isArray(savedCfg.sources[el.path].use), 'escolhas ficam salvas no config.json');

  // ---------- meus plugins: listar e apagar ----------
  const ownOnly = (r) => r.plugins.filter((p) => !p.bundled);
  let mine = await getJ('/api/myplugins');
  ok(mine.plugins.some((p) => p.bundled && p.name === 'Fabeta OBS Plugin'), 'Fabeta OBS Plugin aparece como incluído');
  mine = { plugins: ownOnly(mine) };
  ok(mine.plugins.length === 2 && mine.plugins.every((p) => !p.borrowed) && mine.plugins.find((p) => p.uuid === 'com.fake.vendor').usedBy === 1, 'lista meus plugins e quantos botões usam cada um');
  ok((await post('/api/myplugins/delete', { folder: 'com.fake.two.sdPlugin' })).ok, 'apaga um plugin');
  mine = { plugins: ownOnly(await getJ('/api/myplugins')) };
  ok(mine.plugins.length === 1 && !fs.existsSync(path.join(dataDir, 'plugins', 'com.fake.two.sdPlugin')), 'pasta do plugin apagado some');
  ok((await post('/api/myplugins/delete', { folder: '..' })).status === 400, 'recusa apagar fora da pasta de plugins');
  ok(fs.existsSync(two), 'o plugin original da Elgato não é tocado');
  // Plugin em uso e rodando: para o processo antes de apagar.
  const usedId = Object.keys(keys).find((id) => String(keys[id].title).startsWith('Externo:'));
  ok((await post('/api/myplugins/delete', { folder: 'com.fake.vendor.sdPlugin' })).ok, 'apaga um plugin em uso (rodando)');
  await sleep(400);
  ok(!fs.existsSync(path.join(dataDir, 'plugins', 'com.fake.vendor.sdPlugin')) && keys[usedId].missing, 'botão que usava o plugin fica sem ação');

  // ---------- ícones personalizados ----------
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  ok((await post('/api/icon', { id: '0,0', state: 0, image: PNG })).ok, 'define ícone próprio no contador');
  await sleep(200);
  ok(keys['0,0'].image !== PNG, 'sem "manter", a imagem do plugin continua valendo');
  ok((await post('/api/icon', { id: '0,0', state: 0, lock: true })).ok, 'liga "manter meu ícone"');
  await sleep(200);
  ok(keys['0,0'].image === PNG, 'com "manter", o celular mostra o meu ícone');
  ws.send(JSON.stringify({ type: 'press', id: '0,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  await sleep(300);
  ok(keys['0,0'].image === PNG, 'meu ícone continua depois do plugin redesenhar');
  await post('/api/icon', { id: '0,0', state: 0, lock: false });
  await post('/api/icon', { id: '0,0', state: 0, image: null });
  await sleep(200);
  ok(/data:image\/svg/.test(keys['0,0'].image), 'restaurar volta à imagem do plugin');
  const SVG = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const togState = keys['1,0'].title === 'ON' ? 1 : 0;
  ok((await post('/api/icon', { id: '1,0', state: togState, image: SVG })).ok, 'ícone para um estado do liga/desliga');
  await sleep(200);
  ok(keys['1,0'].image === SVG, 'ícone do estado atual aparece');
  ws.send(JSON.stringify({ type: 'press', id: '1,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '1,0' }));
  await sleep(300);
  ok(keys['1,0'].image !== SVG && /toggle-/.test(keys['1,0'].image), 'outro estado mantém o ícone do plugin');
  ok((await post('/api/icon', { id: '1,0', state: 0, image: 'javascript:alert(1)' })).status === 400, 'recusa imagem inválida');

  // ---------- título e fundo ----------
  ok((await post('/api/title', { id: '0,0', title: 'Cena Cam' })).ok, 'escreve um título próprio');
  ok((await post('/api/style', { id: '0,0', align: 'top', size: 18, color: '#ffcc00', bg: '#123456' })).ok, 'muda posição, tamanho, cor e fundo');
  await sleep(200);
  const v = keys['0,0'];
  ok(v.title === 'Cena Cam' && v.align === 'top' && v.size === 18 && v.color === '#ffcc00' && v.bg === '#123456', 'celular recebe título e aparência novos');
  ok((await post('/api/style', { id: '0,0', show: false })).ok && (await sleep(150), keys['0,0'].show === false), 'esconde o título');
  ok((await post('/api/style', { id: '0,0', hideImage: true })).ok && (await sleep(150), keys['0,0'].image === null), 'esconde o ícone (só a cor)');
  ok((await post('/api/style', { id: '0,0', align: 'lado' })).status === 400, 'recusa posição inválida');
  ok((await post('/api/style', { id: '0,0', bg: 'red; x' })).status === 400, 'recusa cor inválida');
  await post('/api/style', { id: '0,0', align: null, size: null, color: null, bg: null, show: null, hideImage: null });
  await post('/api/title', { id: '0,0', title: '' });
  await sleep(200);
  ok(keys['0,0'].title === 'Contador' && keys['0,0'].align === 'bottom' && !keys['0,0'].bg && keys['0,0'].image, '"Padrão" volta tudo ao do plugin');

  // ---------- mover botões (arrastar na configuração) ----------
  ok((await post('/api/move', { from: '0,0', to: '3,1' })).ok, 'move o contador para um lugar vazio');
  await sleep(500);
  ok(keys['0,0'].empty && /data:image\/svg/.test(keys['3,1'].image || ''), 'celular vê o contador na posição nova');
  const cntBefore = decodeURIComponent(keys['3,1'].image).match(/>(\d+)</)[1];
  ws.send(JSON.stringify({ type: 'press', id: '3,1' }));
  ws.send(JSON.stringify({ type: 'release', id: '3,1' }));
  await sleep(300);
  ok(decodeURIComponent(keys['3,1'].image).match(/>(\d+)</)[1] !== cntBefore, 'contador continua funcionando depois de mover');
  const togTitle = keys['1,0'].title;
  ok((await post('/api/move', { from: '1,0', to: '2,1' })).ok, 'arrasta um botão sobre outro');
  await sleep(500);
  ok(keys['2,1'].title === togTitle && keys['1,0'].title !== togTitle && !keys['1,0'].empty, 'os dois trocam de lugar');
  ok((await post('/api/move', { from: '2,1', to: '2,1', toPage: 1 })).ok, 'leva um botão para a página 2');
  await sleep(300);
  ok(keys['2,1'].empty, 'botão sai da página atual');
  const prof2 = await (await fetch(BASE + '/api/state')).json();
  ok(!prof2.profileKeys['2,1'], 'e não está mais na página 1');
  ok((await post('/api/move', { from: '9,9', to: '0,0' })).status === 400, 'recusa mover botão que não existe');

  ws.close();

  // ---------- desligamento pedido pelo app da bandeja ----------
  ok((await post('/api/shutdown', {})).ok, 'aceita pedido de desligamento');
  const exited = await new Promise((resolve) => { host.once('exit', () => resolve(true)); setTimeout(() => resolve(false), 5000); });
  ok(exited, 'host encerra sozinho após /api/shutdown');
  const prof = JSON.parse(fs.readFileSync(path.join(dataDir, 'profile.json'), 'utf8'));
  ok(prof.pages.length === 2 && prof.pages[0].keys['3,1'] && !prof.pages[0].keys['0,0'], 'perfil salvo antes de sair (com o botão movido)');
  ok(prof.pages[1].keys['2,1'] && prof.pages[1].keys['2,1'].icons && prof.pages[1].keys['2,1'].icons[togState] === SVG, 'ícones vão junto quando o botão muda de página');

  console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo');
  finish(fails ? 1 : 0);
})().catch((e) => { console.error(e); finish(1); });

function finish(code) {
  host.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
}
