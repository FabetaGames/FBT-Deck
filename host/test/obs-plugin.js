// O Fabeta OBS Plugin (incluído no FBT Deck) funcionando de ponta a ponta:
// celular -> FBT Deck -> plugin (no navegador escondido) -> OBS (simulado, obs-websocket v5) -> de volta.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { acceptUpgrade } = require('../src/ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const BASE = 'http://127.0.0.1:3900';
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

// ---------- OBS simulado ----------
const obs = { replay: false, toggles: 0, clients: new Set(), identified: false };
const obsSrv = http.createServer((q, s) => { s.writeHead(404); s.end(); });
obsSrv.on('upgrade', (req, socket) => {
  const c = acceptUpgrade(req, socket);
  if (!c) return;
  obs.clients.add(c);
  c.on('close', () => obs.clients.delete(c));
  c.send({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1 } }); // Hello sem senha
  c.on('message', (t) => {
    const m = JSON.parse(t);
    if (m.op === 1) { obs.identified = true; c.send({ op: 2, d: { negotiatedRpcVersion: 1 } }); return; }
    if (m.op !== 6) return;
    const { requestType: type, requestId } = m.d;
    let data = {};
    if (type === 'GetReplayBufferStatus') data = { outputActive: obs.replay };
    else if (type === 'ToggleReplayBuffer') { obs.replay = !obs.replay; obs.toggles++; data = { outputActive: obs.replay }; }
    else if (type === 'GetCurrentProgramScene') data = { currentProgramSceneName: 'Cena 1' };
    c.send({ op: 7, d: { requestType: type, requestId, requestStatus: { result: true, code: 100 }, responseData: data } });
  });
});
const obsEvent = (eventType, eventData) => { for (const c of obs.clients) c.send({ op: 5, d: { eventType, eventIntent: 64, eventData } }); };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-obs-'));
let host;

(async () => {
  await new Promise((r) => obsSrv.listen(4455, '127.0.0.1', r));
  host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
    env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'nada') }, stdio: 'inherit',
  });
  await sleep(1500);

  const st = await (await fetch(BASE + '/api/state')).json();
  const acts = st.plugins.flatMap((p) => p.actions.map((a) => a.uuid));
  ok(acts.includes('com.obsreplay.streamdock.toggle') && acts.length >= 17, 'Fabeta OBS Plugin já vem na aba Ações (17 ações)');
  const mine = await (await fetch(BASE + '/api/myplugins')).json();
  const fab = mine.plugins.find((p) => p.name === 'Fabeta OBS Plugin');
  ok(fab && fab.bundled && fab.version === '1.1.0', 'aparece em Meus plugins como "incluído no FBT Deck"');

  const keys = {};
  const ws = new WebSocket(`ws://127.0.0.1:3900/ws`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'layout') m.keys.forEach((k) => (keys[k.id] = k));
    if (m.type === 'key') keys[m.key.id] = m.key;
  };
  await new Promise((r) => (ws.onopen = r));
  ok((await post('/api/key', { id: '0,0', action: 'com.obsreplay.streamdock.toggle' })).ok, 'botão "Buffer de Repetição" no FBT Deck');

  // O plugin é HTML: roda no navegador escondido e conecta no OBS sozinho.
  for (let i = 0; i < 120 && !obs.identified; i++) await sleep(250);
  ok(obs.identified, 'plugin conectou no OBS (obs-websocket v5)');
  await sleep(500);
  ok(/toggle_off/.test(keys['0,0'].image || ''), 'botão começa desligado (ícone toggle_off)');

  ws.send(JSON.stringify({ type: 'press', id: '0,0' }));
  ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  for (let i = 0; i < 20 && obs.toggles < 1; i++) await sleep(150);
  await sleep(400);
  ok(obs.toggles === 1 && obs.replay, 'toque no celular liga o Buffer de Repetição no OBS');
  ok(/toggle_on/.test(keys['0,0'].image || ''), 'botão fica verde (ícone toggle_on)');

  obs.replay = false;
  obsEvent('ReplayBufferStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  await sleep(800);
  ok(/toggle_off/.test(keys['0,0'].image || ''), 'desligar pelo próprio OBS atualiza o botão no celular');

  const piUrl = (await (await fetch(BASE + '/api/state')).json()).profileKeys['0,0'].pi;
  const piHtml = await (await fetch(piUrl)).text();
  ok(piHtml.includes('Conexão com o OBS') && piHtml.includes("'registerPropertyInspector'"), 'tela de configuração do plugin abre no FBT Deck');

  ws.close();
  console.log(fails ? `\n${fails} falha(s)` : '\nFabeta OBS Plugin: tudo certo');
  finish(fails ? 1 : 0);
})().catch((e) => { console.error(e); finish(1); });

function finish(code) {
  try { host && host.kill('SIGTERM'); } catch {}
  obsSrv.close();
  setTimeout(() => process.exit(code), 600);
}
