// Plugins do Touch Portal: um plugin falso (Node) conversa com o FBT Deck pelo protocolo do Touch Portal.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { makeZip } = require('./zip-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const waitFor = async (fn, ms = 15000) => { for (let t = 0; t < ms; t += 200) { const v = await fn(); if (v) return v; await sleep(200); } return null; };

const TP_PORT = 22136;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-tp-'));
const scanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-tproot-'));
const tpPlugins = path.join(scanRoot, 'TouchPortal', 'plugins');
const plug = path.join(tpPlugins, 'TPTest');
fs.mkdirSync(path.join(plug, 'images'), { recursive: true });
const report = path.join(dataDir, 'tp-report.jsonl');
const node = JSON.stringify(process.execPath);

fs.writeFileSync(path.join(plug, 'entry.tp'), JSON.stringify({
  sdk: 6, version: 3, name: 'TP Teste', id: 'tp.test',
  plugin_start_cmd: `${node} "%TP_PLUGIN_FOLDER%TPTest/plugin.js"`,
  settings: [{ name: 'Chave', type: 'text', default: 'padrao' }],
  categories: [{
    id: 'tp.test.cat', name: 'Teste', imagepath: '%TP_PLUGIN_FOLDER%TPTest/images/icon.png',
    actions: [
      { id: 'tp.test.say', name: 'Dizer', type: 'communicate', format: 'Dizer {$msg$}',
        data: [
          { id: 'msg', type: 'text', label: 'Mensagem', default: 'ola' },
          { id: 'mode', type: 'choice', label: 'Modo', default: 'A', valueChoices: ['A', 'B'] },
          { id: 'on', type: 'switch', label: 'Ligado', default: false },
        ] },
      { id: 'tp.test.hold', name: 'Segurar', type: 'communicate', hasHoldFunctionality: true, data: [] },
      { id: 'tp.test.exec', name: 'Executar', type: 'execute',
        execution_cmd: `${node} "%TP_PLUGIN_FOLDER%TPTest/exec.js" {$txt$}`, data: [{ id: 'txt', type: 'text', label: 'Texto', default: 'rodou' }] },
    ],
    states: [{ id: 'tp.test.count', type: 'text', desc: 'Contador', default: '0' }],
  }],
}));
fs.writeFileSync(path.join(plug, 'images', 'icon.png'), Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'));
fs.writeFileSync(path.join(plug, 'exec.js'), `require('fs').writeFileSync(${JSON.stringify(path.join(dataDir, 'exec.txt'))}, process.argv[2] || '');`);
// O plugin falso: registra tudo que recebe e responde como um plugin de verdade.
fs.writeFileSync(path.join(plug, 'plugin.js'), `
const net = require('net'), fs = require('fs');
const rep = (o) => fs.appendFileSync(${JSON.stringify(report)}, JSON.stringify(o) + '\\n');
const s = net.connect(Number(process.env.FBTDECK_TP_PORT), '127.0.0.1', () => s.write(JSON.stringify({ type: 'pair', id: 'tp.test' }) + '\\n'));
let buf = '', n = 0;
const send = (o) => s.write(JSON.stringify(o) + '\\n');
s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  rep(m);
  if (m.type === 'info') { send({ type: 'choiceUpdate', id: 'mode', value: ['A', 'B', 'C'] }); send({ type: 'createState', id: 'tp.test.extra', desc: 'Extra', defaultValue: 'x' }); }
  if (m.type === 'action') { n++; send({ type: 'stateUpdate', id: 'tp.test.count', value: String(n) }); }
  if (m.type === 'listChange') send({ type: 'choiceUpdate', id: 'mode', instanceId: m.instanceId, value: ['A', 'B', 'Z'] });
  if (m.type === 'settings') send({ type: 'settingUpdate', name: 'Visto', value: 'sim' });
  if (m.type === 'closePlugin') { rep({ type: 'bye' }); process.exit(0); }
} });
s.on('close', () => process.exit(0));
`);
const reports = () => { try { return fs.readFileSync(report, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ webPort: 0 }));
const BASE = 'http://127.0.0.1:3900';
const get = async (p) => (await fetch(BASE + p)).json();
const post = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json() }; };

const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
  env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: scanRoot, FBTDECK_DOWNLOADS: path.join(dataDir, 'n'), FBTDECK_TP_PORT: String(TP_PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let out = '';
host.stdout.on('data', (d) => { out += d; process.stdout.write(d); });

(async () => {
  await sleep(1500);
  // ---------- aparece em Outros plugins ----------
  await post('/api/sources/rescan', {});
  const src = await waitFor(async () => (await get('/api/sources')).items.find((i) => i.vendor === 'Touch Portal'));
  ok(src && src.sd === 1 && src.plugins[0].format === 'tp' && src.plugins[0].name === 'TP Teste' && src.plugins[0].status === 'ok', 'pasta do Touch Portal aparece em Outros plugins');
  let r = await post('/api/sources/use', { path: tpPlugins, plugin: 'TPTest', use: true });
  ok(r.status === 200, '"Usar" no plugin do Touch Portal');
  const st = await get('/api/state');
  const tpp = st.plugins.find((p) => p.uuid === 'tp.test');
  ok(tpp && tpp.code === 'tp' && tpp.actions.map((a) => a.uuid).join() === 'tp.test.say,tp.test.hold,tp.test.exec', 'ações do entry.tp aparecem na aba Ações');
  ok(tpp && tpp.actions[0].icon && /icon\.png$/.test(tpp.actions[0].icon), 'ícone da categoria vira o ícone das ações');

  // ---------- plugin inicia quando um botão usa ----------
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  const { token } = await (await fetch(BASE + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: cfg.pin }) })).json();
  ok(!reports().length, 'plugin não abre enquanto nenhum botão usa');
  for (const [id, action] of [['0,0', 'tp.test.say'], ['1,0', 'tp.test.hold'], ['2,0', 'tp.test.exec']]) await post('/api/key', { id, action });
  const info = await waitFor(() => reports().find((m) => m.type === 'info'));
  ok(info && info.settings && info.settings[0].Chave === 'padrao', 'plugin conecta (pair) e recebe info com as configurações padrão');

  // ---------- configuração do botão (tela gerada do entry.tp) ----------
  const state = await get('/api/state');
  const piUrl = state.profileKeys['0,0'].pi;
  ok(/\/pi\/[0-9A-F]{32}$/.test(piUrl || ''), 'botão do Touch Portal tem tela de configuração');
  const html = await (await fetch(piUrl)).text();
  ok(html.includes('Touch Portal') && html.includes('"id":"mode"') && html.includes('connectElgatoStreamDeckSocket('), 'tela gerada com os campos do entry.tp');
  const ctx = piUrl.split('/').pop();
  const pport = new URL(piUrl).port;
  const pi = new WebSocket(`ws://127.0.0.1:${pport}`);
  const piMsgs = [];
  pi.onmessage = (e) => piMsgs.push(JSON.parse(e.data));
  await new Promise((res) => (pi.onopen = res));
  pi.send(JSON.stringify({ event: 'registerPropertyInspector', uuid: ctx }));
  await sleep(200);
  pi.send(JSON.stringify({ event: 'sendToPlugin', context: ctx, payload: { get: 'tpInfo' } }));
  const tpInfo = await waitFor(() => piMsgs.find((m) => m.event === 'sendToPropertyInspector' && m.payload.tpChoices));
  ok(tpInfo && tpInfo.payload.tpChoices.mode.join() === 'A,B,C' && tpInfo.payload.tpConnected, 'lista de opções vem do plugin (choiceUpdate)');
  ok(tpInfo && tpInfo.payload.tpStates.some((s) => s.id === 'tp.test.extra'), 'estados criados pelo plugin (createState) aparecem para escolher');

  pi.send(JSON.stringify({ event: 'setSettings', context: ctx, payload: { msg: 'oi', mode: 'B', on: 'On', __state: 'tp.test.count' } }));
  const lc = await waitFor(() => reports().find((m) => m.type === 'listChange'));
  ok(lc && lc.listId === 'mode' && lc.value === 'B' && lc.instanceId === ctx && lc.actionId === 'tp.test.say', 'mudar a lista avisa o plugin (listChange)');
  const perInst = await waitFor(() => piMsgs.filter((m) => m.event === 'sendToPropertyInspector').find((m) => m.payload.tpChoices.mode.includes('Z')));
  ok(perInst, 'opções específicas do botão (choiceUpdate com instanceId) chegam na tela');

  // ---------- apertar ----------
  const ws = new WebSocket(`ws://127.0.0.1:3900/ws?t=${token}`);
  const keys = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'key') keys[m.key.id] = m.key; if (m.type === 'layout') for (const k of m.keys) keys[k.id] = k; };
  await new Promise((res) => (ws.onopen = res));
  await sleep(300);
  ws.send(JSON.stringify({ type: 'press', id: '0,0' })); ws.send(JSON.stringify({ type: 'release', id: '0,0' }));
  const act = await waitFor(() => reports().find((m) => m.type === 'action'));
  ok(act && act.actionId === 'tp.test.say' && JSON.stringify(act.data) === JSON.stringify([{ id: 'msg', value: 'oi' }, { id: 'mode', value: 'B' }, { id: 'on', value: 'On' }]), 'apertar manda "action" com os valores do botão');
  ok(await waitFor(() => keys['0,0'] && keys['0,0'].title === '1'), 'estado do plugin (stateUpdate) aparece no botão');

  // Segurar: só com a opção ligada manda down/up.
  ws.send(JSON.stringify({ type: 'press', id: '1,0' })); ws.send(JSON.stringify({ type: 'release', id: '1,0' }));
  ok(await waitFor(() => reports().some((m) => m.type === 'action' && m.actionId === 'tp.test.hold')), 'ação com "segurar" desligado manda action');
  const s2 = await get('/api/state');
  const ctx2 = s2.profileKeys['1,0'].pi.split('/').pop();
  const pi2 = new WebSocket(`ws://127.0.0.1:${pport}`);
  await new Promise((res) => (pi2.onopen = res));
  pi2.send(JSON.stringify({ event: 'registerPropertyInspector', uuid: ctx2 }));
  await sleep(200);
  pi2.send(JSON.stringify({ event: 'setSettings', context: ctx2, payload: { __hold: 'On' } }));
  await sleep(300);
  ws.send(JSON.stringify({ type: 'press', id: '1,0' }));
  const down = await waitFor(() => reports().find((m) => m.type === 'down'));
  ws.send(JSON.stringify({ type: 'release', id: '1,0' }));
  const up = await waitFor(() => reports().find((m) => m.type === 'up'));
  ok(down && up && down.actionId === 'tp.test.hold', 'com "segurar" ligado manda down ao apertar e up ao soltar');

  // Ação "execute": roda o comando do entry.tp com o valor do botão.
  ws.send(JSON.stringify({ type: 'press', id: '2,0' })); ws.send(JSON.stringify({ type: 'release', id: '2,0' }));
  const ex = await waitFor(() => { try { return fs.readFileSync(path.join(dataDir, 'exec.txt'), 'utf8'); } catch { return null; } });
  ok(ex === 'rodou', 'ação do tipo "execute" roda o comando com o valor do botão');

  // Configurações do plugin (valem para todos os botões).
  pi2.send(JSON.stringify({ event: 'setGlobalSettings', context: ctx2, payload: { Chave: 'nova' } }));
  const sets = await waitFor(() => reports().find((m) => m.type === 'settings'));
  ok(sets && sets.values.some((v) => v.Chave === 'nova'), 'mudar configuração do plugin manda "settings"');
  await sleep(500);
  const prof = JSON.parse(fs.readFileSync(path.join(dataDir, 'profile.json'), 'utf8'));
  ok(prof.globalSettings['tp.test'] && prof.globalSettings['tp.test'].Visto === 'sim', 'settingUpdate do plugin fica salvo');

  // ---------- parar ----------
  await post('/api/sources/use', { path: tpPlugins, plugin: 'TPTest', use: false });
  ok(await waitFor(() => reports().some((m) => m.type === 'bye')), 'deixar de usar fecha o plugin (closePlugin)');

  // ---------- instalar .tpp ----------
  const tppFile = makeZip({ 'TPZip/entry.tp': JSON.stringify({ sdk: 6, version: 1, name: 'TP Zip', id: 'tp.zip', categories: [{ id: 'c', name: 'C', actions: [{ id: 'tp.zip.a', name: 'A', type: 'communicate' }] }] }), 'TPZip/x.txt': 'x' });
  const ir = await fetch(BASE + '/api/myplugins/install', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: tppFile });
  const ij = await ir.json();
  ok(ir.status === 200 && ij.folder === 'TPZip' && fs.existsSync(path.join(dataDir, 'plugins', 'TPZip', 'entry.tp')), 'arquivo .tpp do Touch Portal é instalado');
  const mine = await get('/api/myplugins');
  ok(mine.plugins.some((p) => p.folder === 'TPZip' && p.format === 'tp'), 'aparece em Meus plugins como Touch Portal');
  r = await post('/api/myplugins/delete', { folder: 'TPZip' });
  ok(r.status === 200 && !fs.existsSync(path.join(dataDir, 'plugins', 'TPZip')), 'dá para apagar o plugin do Touch Portal');

  ws.close(); pi.close(); pi2.close();
  host.kill('SIGTERM');
  console.log(fails ? `\n${fails} falha(s)` : '\nTouch Portal: tudo certo');
  setTimeout(() => process.exit(fails ? 1 : 0), 800);
})().catch((e) => { console.error(e); host.kill(); process.exit(1); });
