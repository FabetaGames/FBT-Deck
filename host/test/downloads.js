// Aviso de plugin baixado: vigia da pasta Downloads.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { makeZip } = require('./zip-helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const manifest = (id, name) => JSON.stringify({ Name: name, UUID: id, Version: '1.0', SDKVersion: 2, CodePath: 'a.html', Actions: [{ UUID: `${id}.a`, Name: 'A', States: [{}] }] });
const ELGATO = Buffer.concat([Buffer.from('ELGATO\x01\x00', 'latin1'), Buffer.from([0x97, 0x10, 0x00, 0xa0, 0xff, 0x03])]);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-dl-'));
const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-downloads-'));
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ webPort: 0 }));
// Já estava na pasta antes de abrir o FBT Deck: não deve avisar.
const old = path.join(dlDir, 'antigo.streamDeckPlugin');
fs.writeFileSync(old, makeZip({ 'com.antigo.sdPlugin/manifest.json': manifest('com.antigo', 'Antigo') }));

const BASE = 'http://127.0.0.1:3900';
const get = async (p) => (await fetch(BASE + p)).json();
const post = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, j: await r.json() }; };
const items = async () => (await get('/api/downloads')).items;
const waitFor = async (fn, ms = 12000) => { for (let t = 0; t < ms; t += 300) { const v = await fn(); if (v) return v; await sleep(300); } return null; };

let out = '';
const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
  env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_DOWNLOADS: dlDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'nada') }, stdio: ['ignore', 'pipe', 'inherit'],
});
host.stdout.on('data', (d) => { out += d; process.stdout.write(d); });

(async () => {
  await sleep(1500);
  let d = await get('/api/downloads');
  ok(d.enabled && path.resolve(d.dir) === path.resolve(dlDir) && d.items.length === 0, 'vigia a pasta Downloads; arquivo que já estava lá não gera aviso');

  fs.writeFileSync(path.join(dlDir, 'bom-1.0.streamDeckPlugin'), makeZip({ 'com.bom.sdPlugin/manifest.json': manifest('com.bom', 'Plugin Bom'), 'com.bom.sdPlugin/a.html': '' }));
  fs.writeFileSync(path.join(dlDir, 'fechado.streamDeckPlugin'), makeZip({ 'com.fechado.sdPlugin/manifest.json': ELGATO }));
  fs.writeFileSync(path.join(dlDir, 'fotos.zip'), makeZip({ 'foto.txt': 'x' }));
  fs.writeFileSync(path.join(dlDir, 'quebrado.zip'), 'não é zip');
  fs.writeFileSync(path.join(dlDir, 'baixando.streamDeckPlugin.crdownload'), 'meio arquivo');

  const list = await waitFor(async () => { const l = await items(); return l.length >= 2 ? l : null; });
  ok(list && list.length === 2, 'avisa só dos plugins (ignora .zip comum, zip quebrado e download em andamento)');
  const good = list && list.find((x) => x.fileName === 'bom-1.0.streamDeckPlugin');
  const bad = list && list.find((x) => x.fileName === 'fechado.streamDeckPlugin');
  ok(good && good.status === 'ok' && good.name === 'Plugin Bom' && good.actions === 1 && !('file' in good), 'plugin bom: nome e ações (sem expor o caminho)');
  ok(bad && bad.status === 'protected' && /criptografado/.test(bad.problem), 'plugin protegido: avisa antes de instalar');
  ok(/Plugin baixado: Plugin Bom \(bom-1\.0\.streamDeckPlugin\)/.test(out), 'log tem a linha que o app da bandeja usa para o aviso');

  let r = await post('/api/downloads/install', { id: bad.id });
  ok(r.status === 400 && /criptografado/.test(r.j.error), 'instalar o protegido é recusado');
  r = await post('/api/downloads/install', { id: good.id });
  ok(r.status === 200 && r.j.folder === 'com.bom.sdPlugin' && fs.existsSync(path.join(dataDir, 'plugins', 'com.bom.sdPlugin', 'a.html')), 'Instalar: plugin instalado a partir do arquivo baixado');
  ok((await get('/api/state')).plugins.some((p) => p.actions.some((a) => a.uuid === 'com.bom.a')), 'ações aparecem na aba Ações');
  ok(!(await items()).some((x) => x.id === good.id), 'depois de instalar, sai da lista');
  r = await post('/api/downloads/install', { id: 'inventado' });
  ok(r.status === 400, 'id que não está na lista é recusado (não instala caminho qualquer)');

  await post('/api/downloads/dismiss', { id: bad.id });
  ok((await items()).length === 0, 'Ignorar tira da lista');
  await sleep(6000);
  ok((await items()).length === 0, 'arquivo ignorado não volta a avisar');

  // Baixar de novo (arquivo novo) avisa outra vez.
  fs.writeFileSync(path.join(dlDir, 'bom-1.0 (1).streamDeckPlugin'), makeZip({ 'com.bom.sdPlugin/manifest.json': manifest('com.bom', 'Plugin Bom') }));
  ok(await waitFor(async () => (await items()).some((x) => x.fileName === 'bom-1.0 (1).streamDeckPlugin')), 'baixar de novo avisa outra vez');

  r = await post('/api/downloads/watch', { on: false });
  ok(r.status === 200 && !r.j.enabled && r.j.items.length === 0, 'desligar o aviso esvazia a lista');
  ok(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).watchDownloads === false, 'escolha fica salva no config.json');
  fs.writeFileSync(path.join(dlDir, 'outro.streamDeckPlugin'), makeZip({ 'com.outro.sdPlugin/manifest.json': manifest('com.outro', 'Outro') }));
  await sleep(7000);
  ok(!/Plugin baixado: Outro/.test(out), 'com o aviso desligado, não olha a pasta');
  await post('/api/downloads/watch', { on: true });
  await sleep(6000);
  ok(!/Plugin baixado: Outro/.test(out) && (await items()).length === 0, 'ao religar, o que foi baixado com o aviso desligado não gera aviso');

  const x = await fetch(BASE + '/api/downloads/install', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{"id":"x"}' });
  ok(x.status === 403, 'outro site não consegue mandar instalar');

  host.kill('SIGTERM');
  console.log(fails ? `\n${fails} falha(s)` : '\nPlugins baixados: tudo certo');
  setTimeout(() => process.exit(fails ? 1 : 0), 500);
})().catch((e) => { console.error(e); host.kill(); process.exit(1); });
