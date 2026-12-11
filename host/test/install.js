// Instalar plugin baixado (.streamDeckPlugin / .zip) e marcação de plugins protegidos.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) fails++; };

// --- zip mínimo para os testes ---
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function makeZip(files, { flags = 0 } = {}) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags | 0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags | 0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, n, comp); centrals.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const manifest = (id, name, ver = '1.0') => JSON.stringify({ Name: name, UUID: id, Version: ver, SDKVersion: 2, CodePath: 'app.html', Actions: [{ UUID: `${id}.a`, Name: `${name} A`, States: [{}] }] });
const ELGATO = Buffer.concat([Buffer.from('ELGATO\x01\x00', 'latin1'), Buffer.from([0x97, 0x10, 0x00, 0xa0, 0xff, 0x03, 0x00, 0x7e, 0x22, 0x91])]);

// --- pastas de teste ---
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-inst-'));
const vendor = fs.mkdtempSync(path.join(os.tmpdir(), 'fbtdeck-vendor-'));
const mk = (id, man, extra = {}) => {
  const d = path.join(vendor, `${id}.sdPlugin`);
  fs.mkdirSync(d);
  if (man != null) fs.writeFileSync(path.join(d, 'manifest.json'), man);
  for (const [f, c] of Object.entries(extra)) fs.writeFileSync(path.join(d, f), c);
};
mk('com.v.normal', manifest('com.v.normal', 'Normal'));
mk('com.elgato.volume-controller', ELGATO, { 'en.json': JSON.stringify({ Name: 'Volume Controller' }) });
mk('com.outro.fechado', Buffer.from([0x00, 0x13, 0x88, 0xfe, 0x00, 0x01, 0x02, 0x03, 0x99, 0x00, 0x00, 0x7f]));
mk('com.elgato.keycreator', JSON.stringify({ Name: 'Icon Library', SDKVersion: 2, IconEditorPath: 'index.html' }));
mk('com.v.sobra', null);
// Config antiga com um protegido marcado como "Usar": deve sair da lista ao iniciar.
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
  pin: '123456', token: 'x'.repeat(32), webPort: 0,
  sources: { [vendor]: { use: ['com.v.normal.sdPlugin', 'com.elgato.volume-controller.sdPlugin'] } },
}));

const BASE = 'http://127.0.0.1:3900';
const get = async (p) => (await fetch(BASE + p)).json();
const post = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
const install = async (buf, headers = {}) => {
  const r = await fetch(BASE + '/api/myplugins/install', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: buf });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, j };
};
const actionIds = async () => (await get('/api/state')).plugins.flatMap((p) => p.actions.map((a) => a.uuid));
const userDir = path.join(dataDir, 'plugins');
const leftovers = () => fs.readdirSync(userDir).filter((f) => f.startsWith('.instalando'));

let out = '';
const host = spawn(process.execPath, [path.join(__dirname, '..', 'host.js')], {
  env: { ...process.env, FBTDECK_DATA: dataDir, FBTDECK_SCAN_ROOTS: path.join(dataDir, 'nada') }, stdio: ['ignore', 'pipe', 'inherit'],
});
host.stdout.on('data', (d) => { out += d; process.stdout.write(d); });

(async () => {
  await sleep(1500);

  // ---------- marcação de protegidos ----------
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  ok(JSON.stringify(cfg.sources[vendor].use) === JSON.stringify(['com.v.normal.sdPlugin']), 'ao iniciar, plugin protegido sai da lista "Usar"');
  const src = (await get('/api/sources')).items.find((i) => i.path === vendor);
  const by = (f) => src.plugins.find((p) => p.folder === f);
  ok(by('com.v.normal.sdPlugin').status === 'ok', 'plugin normal: status ok');
  const vc = by('com.elgato.volume-controller.sdPlugin');
  ok(vc.status === 'protected' && /Elgato/.test(vc.protectedBy) && /criptografado/.test(vc.problem), 'manifest "ELGATO..." aparece como protegido pela Elgato');
  ok(vc.name === 'Volume Controller', 'protegido mostra o nome do en.json');
  ok(by('com.outro.fechado.sdPlugin').status === 'protected', 'manifest binário de outro fabricante também aparece como protegido');
  ok(by('com.elgato.keycreator.sdPlugin').status === 'noactions', 'Icon Library aparece como "sem botões"');
  ok(by('com.v.sobra.sdPlugin').status === 'missing', 'pasta sem manifest aparece como sobra');
  ok(src.blocked === 2, 'contagem de protegidos na pasta');
  let r = await post('/api/sources/use', { path: vendor, plugin: 'com.elgato.volume-controller.sdPlugin', use: true });
  ok(r.status === 400 && /criptografado/.test(r.j.error), '"Usar" num protegido é recusado com a explicação');
  r = await post('/api/sources/copy', { path: vendor, plugin: 'com.outro.fechado.sdPlugin' });
  ok(r.status === 400 && !fs.existsSync(path.join(userDir, 'com.outro.fechado.sdPlugin')), '"Copiar" num protegido é recusado');
  r = await post('/api/sources/use', { path: vendor, use: true });
  const cfg2 = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  ok(r.status === 200 && JSON.stringify(cfg2.sources[vendor].use) === JSON.stringify(['com.v.normal.sdPlugin']), '"Usar todos" marca só os que funcionam');
  r = await post('/api/sources/copy', { path: vendor });
  ok(r.status === 200 && r.j.copied === 1 && fs.readdirSync(userDir).filter((f) => f.endsWith('.sdPlugin')).length === 1, '"Copiar todos" copia só os que funcionam');
  ok((out.match(/com\.elgato\.volume-controller\.sdPlugin: Protegido/g) || []).length <= 1, 'aviso de protegido no log aparece uma vez só');

  // ---------- instalar ----------
  r = await install(makeZip({ 'com.teste.um.sdPlugin/manifest.json': manifest('com.teste.um', 'Teste Um'), 'com.teste.um.sdPlugin/app.html': '<html></html>', 'com.teste.um.sdPlugin/imgs/a.txt': 'x' }));
  ok(r.status === 200 && r.j.folder === 'com.teste.um.sdPlugin' && !r.j.updated, '.streamDeckPlugin normal é instalado');
  ok(fs.existsSync(path.join(userDir, 'com.teste.um.sdPlugin', 'imgs', 'a.txt')), 'arquivos descompactados na pasta do FBT Deck (com subpastas)');
  ok((await actionIds()).includes('com.teste.um.a'), 'ações do plugin instalado aparecem na aba Ações');
  ok((await get('/api/myplugins')).plugins.some((p) => p.folder === 'com.teste.um.sdPlugin' && !p.borrowed), 'aparece em Meus plugins');

  r = await install(makeZip({ 'com.teste.um.sdPlugin/manifest.json': manifest('com.teste.um', 'Teste Um', '2.0') }));
  ok(r.status === 200 && r.j.updated && r.j.version === '2.0', 'instalar de novo atualiza o plugin');
  ok(!fs.existsSync(path.join(userDir, 'com.teste.um.sdPlugin', 'imgs')), 'atualização troca a pasta inteira (sem arquivos velhos)');

  r = await install(makeZip({ 'manifest.json': manifest('com.teste.raiz', 'Raiz'), 'app.html': '' }));
  ok(r.status === 200 && fs.existsSync(path.join(userDir, 'com.teste.raiz.sdPlugin', 'app.html')), '.zip com o manifest na raiz vira pasta UUID.sdPlugin');

  r = await install(makeZip({ 'Download/leia.txt': 'oi', 'Download/com.teste.dentro.sdPlugin/manifest.json': manifest('com.teste.dentro', 'Dentro'), '__MACOSX/com.teste.dentro.sdPlugin/manifest.json': 'lixo' }));
  ok(r.status === 200 && r.j.folder === 'com.teste.dentro.sdPlugin' && !fs.existsSync(path.join(userDir, 'com.teste.dentro.sdPlugin', 'leia.txt')), '.zip com pasta extra por fora: acha o .sdPlugin dentro');

  const before = fs.readdirSync(userDir).sort().join();
  r = await install(makeZip({ 'com.streamstickers.deck.sdPlugin/manifest.json': ELGATO, 'com.streamstickers.deck.sdPlugin/bin/plugin.js': '' }));
  ok(r.status === 400 && /protegido pela Elgato/.test(r.j.error) && /Nada foi instalado/.test(r.j.error), 'plugin com manifest criptografado: recusado com mensagem clara');
  ok(fs.readdirSync(userDir).sort().join() === before, 'nada fica na pasta depois da recusa');

  r = await install(makeZip({ 'com.mal.sdPlugin/manifest.json': manifest('com.mal', 'Mal'), 'com.mal.sdPlugin/../../fora.txt': 'x' }));
  ok(r.status === 400 && /perigoso/.test(r.j.error) && !fs.existsSync(path.join(dataDir, 'fora.txt')) && !fs.existsSync(path.join(userDir, 'com.mal.sdPlugin')), 'caminho "../" dentro do zip é recusado');
  r = await install(makeZip({ 'x.sdPlugin/manifest.json': manifest('x', 'X') }, { flags: 1 }));
  ok(r.status === 400 && /senha/.test(r.j.error), 'zip com senha é recusado');
  r = await install(Buffer.from('isto não é um zip'));
  ok(r.status === 400 && /precisa ser/.test(r.j.error), 'arquivo que não é zip é recusado');
  r = await install(makeZip({ 'leia.txt': 'oi' }));
  ok(r.status === 400 && /manifest\.json/.test(r.j.error), 'zip sem manifest é recusado');
  ok(leftovers().length === 0, 'nenhuma pasta temporária sobrando');

  // ---------- segurança ----------
  let x = await fetch(BASE + '/api/myplugins/install', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
  ok(x.status === 415, 'instalar com Content-Type errado (que outro site conseguiria mandar) é recusado');
  r = await install(makeZip({ 'com.site.sdPlugin/manifest.json': manifest('com.site', 'Site') }), { Origin: 'http://evil.example' });
  ok(r.status === 403 && !fs.existsSync(path.join(userDir, 'com.site.sdPlugin')), 'instalar a partir de outro site é bloqueado');

  // ---------- Meus plugins mostra protegido que já estava na pasta ----------
  fs.mkdirSync(path.join(userDir, 'com.velho.sdPlugin'));
  fs.writeFileSync(path.join(userDir, 'com.velho.sdPlugin', 'manifest.json'), ELGATO);
  const v = (await get('/api/myplugins')).plugins.find((p) => p.folder === 'com.velho.sdPlugin');
  ok(v && v.status === 'protected', 'Meus plugins marca protegido que já estava na pasta (e dá para apagar)');
  r = await post('/api/myplugins/delete', { folder: 'com.velho.sdPlugin' });
  ok(r.status === 200 && !fs.existsSync(path.join(userDir, 'com.velho.sdPlugin')), 'apagar protegido funciona');

  host.kill('SIGTERM');
  console.log(fails ? `\n${fails} falha(s)` : '\nInstalação e protegidos: tudo certo');
  setTimeout(() => process.exit(fails ? 1 : 0), 500);
})().catch((e) => { console.error(e); host.kill(); process.exit(1); });
