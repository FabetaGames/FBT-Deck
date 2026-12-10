// Teste ponta a ponta: sobe o host com dados temporários e simula o celular e o Property Inspector.
// Uso: npm test   (precisa de Chrome/Edge instalado para o teste do plugin HTML)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const BASE = 'http://127.0.0.1:3900';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-test-'));
const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], { env: { ...process.env, FBTDECK_DATA: dataDir }, stdio: 'inherit' });
let cfg;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FALHA') + ' ' + msg); if (!cond) fails++; };

(async () => {
  await sleep(1500);
  cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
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
  // O navegador headless pode demorar para abrir na primeira vez (ex.: no CI): espera até 20 s.
  const clockOf = () => decodeURIComponent(keys['2,0'].image || '');
  for (let i = 0; i < 80 && !/\d\d:\d\d:\d\d/.test(clockOf()); i++) await sleep(250);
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
  ok(/^http:\/\/127\.0\.0\.1:28196\/pi\/[0-9A-F]{32}$/.test(piUrl || ''), 'contador tem Property Inspector');
  ok(st.profileKeys['1,0'].pi === null, 'toggle não tem Property Inspector');
  const piHtml = await (await fetch(piUrl)).text();
  ok(piHtml.includes("'registerPropertyInspector'") && piHtml.includes('<base href="/pfile/'), 'HTML do PI recebe o boot injetado');
  const ctx = piUrl.split('/').pop();
  const piMsgs = [];
  const pi = new WebSocket('ws://127.0.0.1:28196');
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
  const pi2 = new WebSocket('ws://127.0.0.1:28196');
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

  ws.close();
  // ---------- desligamento pedido pelo app da bandeja ----------
  ok((await post('/api/shutdown', {})).ok, 'aceita pedido de desligamento');
  const exited = await new Promise((resolve) => { host.once('exit', () => resolve(true)); setTimeout(() => resolve(false), 5000); });
  ok(exited, 'host encerra sozinho após /api/shutdown');
  const prof = JSON.parse(fs.readFileSync(path.join(dataDir, 'profile.json'), 'utf8'));
  ok(prof.pages.length === 2 && prof.pages[0].keys['0,0'], 'perfil salvo antes de sair');

  console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo');
  finish(fails ? 1 : 0);
})().catch((e) => { console.error(e); finish(1); });

function finish(code) {
  host.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
}
