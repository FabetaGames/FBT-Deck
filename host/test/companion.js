// Programa auxiliar de plugin ("FBTCompanion" no manifest): o FBT Deck abre junto com o plugin,
// passa as origens liberadas e fecha quando o plugin para.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const BASE = 'http://127.0.0.1:3900';
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-comp-'));
const report = path.join(dataDir, 'auxiliar.json');
const plug = path.join(dataDir, 'plugins', 'com.teste.aux.sdPlugin');
fs.mkdirSync(path.join(plug, 'aux'), { recursive: true });
const key = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
fs.writeFileSync(path.join(plug, 'manifest.json'), JSON.stringify({
  Name: 'Plugin com auxiliar', UUID: 'com.teste.aux', CodePath: 'p.js',
  FBTCompanion: { [key]: 'aux/aux.js' },
  Actions: [{ UUID: 'com.teste.aux.a', Name: 'A', States: [{}] }],
}));
fs.writeFileSync(path.join(plug, 'p.js'), `
const a = (n) => process.argv[process.argv.indexOf(n) + 1];
const ws = new WebSocket('ws://127.0.0.1:' + a('-port'));
ws.onopen = () => ws.send(JSON.stringify({ event: a('-registerEvent'), uuid: a('-pluginUUID') }));
ws.onclose = () => process.exit(0);`);
fs.writeFileSync(path.join(plug, 'aux', 'aux.js'), `
require('fs').writeFileSync(${JSON.stringify(report)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), cwd: process.cwd() }));
setInterval(() => {}, 1000);`);

const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
  env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'nada') }, stdio: 'inherit',
});

(async () => {
  await sleep(1500);
  ok(!fs.existsSync(report), 'auxiliar não abre enquanto nenhum botão usa o plugin');
  ok((await post('/api/key', { id: '0,0', action: 'com.teste.aux.a' })).ok, 'botão usa o plugin');
  for (let i = 0; i < 20 && !fs.existsSync(report); i++) await sleep(150);
  const r = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : null;
  ok(r && alive(r.pid), 'auxiliar abre junto com o plugin');
  const args = r ? r.args.join(' ') : '';
  ok(args.includes('--allow-origin http://127.0.0.1:28196') && args.includes('--allow-origin http://localhost:28196'), 'recebe só as origens do FBT Deck');
  ok(args.includes('--parent ' + host.pid), 'recebe o PID do FBT Deck (fecha junto se o FBT Deck cair)');
  ok(r && path.resolve(r.cwd) === path.join(plug, 'aux'), 'roda dentro da pasta do plugin');

  ok((await post('/api/myplugins/delete', { folder: 'com.teste.aux.sdPlugin' })).ok, 'apaga o plugin');
  await sleep(600);
  ok(r && !alive(r.pid), 'auxiliar fecha quando o plugin para');

  console.log(fails ? `\n${fails} falha(s)` : '\nAuxiliar de plugin: tudo certo');
  host.kill('SIGTERM');
  setTimeout(() => process.exit(fails ? 1 : 0), 500);
})().catch((e) => { console.error(e); host.kill(); process.exit(1); });
