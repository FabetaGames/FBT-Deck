// Atualização: config da v0.4 ("Usar direto" na pasta inteira) vira escolha por plugin,
// mantendo marcados só os plugins que algum botão usa.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-mig-'));
const vendor = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-vendor-'));
for (const [id, name] of [['com.v.usado', 'Usado'], ['com.v.livre', 'Livre']]) {
  const d = path.join(vendor, `${id}.sdPlugin`);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ Name: name, UUID: id, Actions: [{ UUID: `${id}.a`, Name: name, States: [{}] }] }));
}
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ sources: { [vendor]: 'use' }, pin: '123456', token: 'x'.repeat(32) }));
fs.writeFileSync(path.join(dataDir, 'profile.json'), JSON.stringify({
  cols: 5, rows: 3, page: 0, pages: [{ keys: { '0,0': { action: 'com.v.usado.a', context: 'A'.repeat(32), settings: {}, state: 0 } } }],
}));

const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
  env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'nada') }, stdio: 'inherit',
});
(async () => {
  await sleep(1500);
  const st = await (await fetch('http://127.0.0.1:3900/api/state')).json();
  const acts = st.plugins.flatMap((p) => p.actions.map((a) => a.uuid));
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  ok(JSON.stringify(cfg.sources[vendor]) === JSON.stringify({ use: ['com.v.usado.sdPlugin'] }), 'config antigo "use" vira lista só com o plugin que um botão usa');
  ok(acts.includes('com.v.usado.a'), 'plugin em uso continua na aba Ações');
  ok(!acts.includes('com.v.livre.a'), 'plugin que ninguém usa sai da aba Ações');
  ok(!st.layout.keys.find((k) => k.id === '0,0').missing, 'o botão existente continua funcionando');
  host.kill('SIGTERM');
  console.log(fails ? `\n${fails} falha(s)` : '\nMigração: tudo certo');
  setTimeout(() => process.exit(fails ? 1 : 0), 500);
})().catch((e) => { console.error(e); host.kill(); process.exit(1); });
