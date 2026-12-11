// "Iniciar com o Windows": a mesma entrada de registro que o app da bandeja e o instalador usam
// (HKCU\Software\Microsoft\Windows\CurrentVersion\Run, valor "FBT Deck Mobile"), então as três
// opções ficam sempre sincronizadas. Não precisa de administrador.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'FBT Deck Mobile';
const trayExe = path.join(__dirname, '..', '..', 'FBTDeck.exe'); // {app}\FBTDeck.exe (host fica em {app}\host)

const supported = () => process.platform === 'win32' && fs.existsSync(trayExe);

const reg = (args) => new Promise((resolve) => {
  execFile('reg.exe', args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '') }));
});

async function status() {
  if (!supported()) return { supported: false, enabled: false };
  const r = await reg(['query', KEY, '/v', NAME]);
  return { supported: true, enabled: r.ok && r.out.includes(NAME) };
}

async function set(enabled) {
  if (!supported()) throw new Error('Disponível só no FBT Deck instalado no Windows');
  const r = enabled
    ? await reg(['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', `"${trayExe}" --minimizado`, '/f'])
    : await reg(['delete', KEY, '/v', NAME, '/f']);
  if (!r.ok && enabled) throw new Error('Não foi possível ligar o início automático');
  return status();
}

module.exports = { status, set };
