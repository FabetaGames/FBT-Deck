// Servidor WebSocket mínimo (RFC 6455), sem dependências.
// Suporta texto, binário, ping/pong, close e mensagens fragmentadas.
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 32 * 1024 * 1024; // 32 MB (imagens base64 podem ser grandes)

class WSConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.open = true;
    this._buf = Buffer.alloc(0);
    this._frag = null; // { opcode, chunks: [] }
    socket.setNoDelay(true);
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
  }

  _closed() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }

  _onData(data) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, data]) : data;
    while (this.open) {
      const b = this._buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this.close(1009);
        len = Number(big); off = 10;
      }
      if (len > MAX_MESSAGE) return this.close(1009);
      const maskOff = off;
      if (masked) off += 4;
      if (b.length < off + len) return;
      let payload = b.subarray(off, off + len);
      if (masked) {
        const mask = b.subarray(maskOff, maskOff + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this._buf = b.subarray(off + len);
      this._frame(fin, opcode, payload);
    }
  }

  _frame(fin, opcode, payload) {
    if (opcode === 0x8) { // close
      this._send(0x8, payload.subarray(0, 2));
      this.socket.end();
      return this._closed();
    }
    if (opcode === 0x9) return this._send(0xA, payload); // ping -> pong
    if (opcode === 0xA) return; // pong
    if (opcode === 0x0) { // continuação
      if (!this._frag) return this.close(1002);
      this._frag.chunks.push(payload);
      if (fin) {
        const { opcode: op, chunks } = this._frag;
        this._frag = null;
        this._deliver(op, Buffer.concat(chunks));
      }
      return;
    }
    if (!fin) { this._frag = { opcode, chunks: [payload] }; return; }
    this._deliver(opcode, payload);
  }

  _deliver(opcode, data) {
    if (opcode === 0x1) this.emit('message', data.toString('utf8'));
    else if (opcode === 0x2) this.emit('binary', data);
  }

  _send(opcode, data) {
    if (!this.open) return;
    const len = data.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, data]));
  }

  send(msg) {
    if (typeof msg !== 'string') msg = JSON.stringify(msg);
    this._send(0x1, Buffer.from(msg, 'utf8'));
  }

  close(code = 1000) {
    if (!this.open) return;
    const b = Buffer.alloc(2); b.writeUInt16BE(code, 0);
    this._send(0x8, b);
    this.socket.end();
    this._closed();
  }
}

// Faz o upgrade de uma requisição HTTP para WebSocket.
function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  return new WSConnection(socket, req);
}

module.exports = { acceptUpgrade, WSConnection };
