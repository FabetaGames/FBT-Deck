// Responde "fbtdeck.local" na rede local (mDNS), para o celular abrir http://fbtdeck.local:3900
// sem precisar do IP. Funciona no iPhone, Windows e Mac; no Android depende da versão.
'use strict';
const dgram = require('dgram');
const os = require('os');

const GROUP = '224.0.0.251';
const PORT = 5353;

function readName(buf, off) {
  const labels = [];
  let jumped = false, end = off, guard = 0;
  while (guard++ < 64) {
    const len = buf[off];
    if (len === undefined) throw new Error('nome truncado');
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) { // ponteiro de compressão
      if (!jumped) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1];
      jumped = true;
      continue;
    }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len));
    off += 1 + len;
  }
  return { name: labels.join('.').toLowerCase(), end };
}

function encodeName(name) {
  const parts = name.split('.').map((l) => { const b = Buffer.from(l); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

// IPv4 da interface que está na mesma rede de quem perguntou.
function addressFor(remote) {
  const toInt = (ip) => ip.split('.').reduce((a, b) => ((a << 8) | Number(b)) >>> 0, 0);
  const r = toInt(remote);
  let fallback = null;
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      if (((toInt(a.address) & toInt(a.netmask)) >>> 0) === ((r & toInt(a.netmask)) >>> 0)) return a.address;
      if (!fallback && !/vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback/i.test(name)) fallback = a.address;
    }
  }
  return fallback;
}

function startMdns(hostname, port, log) {
  const fqdn = `${hostname}.local`.toLowerCase();
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', (e) => { log(`fbtdeck.local desativado: ${e.message}`); try { sock.close(); } catch {} });
  sock.on('message', (buf, rinfo) => {
    try {
      if (buf.length < 12 || (buf.readUInt16BE(2) & 0x8000)) return; // só perguntas
      const qd = buf.readUInt16BE(4);
      let off = 12, wanted = false, unicast = rinfo.port !== PORT;
      for (let i = 0; i < qd; i++) {
        const { name, end } = readName(buf, off);
        const type = buf.readUInt16BE(end), cls = buf.readUInt16BE(end + 2);
        off = end + 4;
        if (name === fqdn && (type === 1 || type === 255)) {
          wanted = true;
          if (cls & 0x8000) unicast = true; // pediu resposta direta (QU)
        }
      }
      if (!wanted) return;
      const ip = addressFor(rinfo.address);
      if (!ip) return;
      const header = Buffer.alloc(12);
      header.writeUInt16BE(unicast ? buf.readUInt16BE(0) : 0, 0);
      header.writeUInt16BE(0x8400, 2); // resposta com autoridade
      header.writeUInt16BE(1, 6);      // 1 resposta
      const rr = Buffer.alloc(10);
      rr.writeUInt16BE(1, 0);          // tipo A
      rr.writeUInt16BE(0x8001, 2);     // classe IN + cache-flush
      rr.writeUInt32BE(120, 4);        // TTL
      rr.writeUInt16BE(4, 8);
      const msg = Buffer.concat([header, encodeName(fqdn), rr, Buffer.from(ip.split('.').map(Number))]);
      if (unicast) sock.send(msg, rinfo.port, rinfo.address);
      else sock.send(msg, PORT, GROUP);
    } catch { /* pacote malformado: ignora */ }
  });
  sock.bind(PORT, () => {
    try { sock.setMulticastTTL(255); sock.setMulticastLoopback(true); } catch {}
    let joined = 0;
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) {
        try { sock.addMembership(GROUP, a.address); joined++; } catch {}
      }
    if (!joined) try { sock.addMembership(GROUP); } catch {}
    log(`Também em: http://${fqdn}:${port}/ (iPhone, Windows e Mac; Android depende da versão)`);
  });
  return sock;
}

module.exports = { startMdns, readName, encodeName, addressFor };
