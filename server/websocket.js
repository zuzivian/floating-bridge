// Minimal RFC 6455 WebSocket server side for Node, no dependencies.
// Only what the local room server needs: text frames, ping/pong, close, size limit.

import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Complete the upgrade handshake on an http 'upgrade' event.
 * Returns a small socket wrapper: { send(text), close(code), onmessage, onclose }.
 */
export function acceptWebSocket(req, socket, { maxPayload = 4096 } = {}) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers.upgrade?.toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);

  const ws = {
    onmessage: null,
    onclose: null,
    closed: false,
    send(text) {
      if (ws.closed) return;
      socket.write(frame(0x1, Buffer.from(text, 'utf8')));
    },
    close(code = 1000) {
      if (ws.closed) return;
      const body = Buffer.alloc(2);
      body.writeUInt16BE(code);
      socket.write(frame(0x8, body));
      finish();
      socket.end();
    },
  };

  let buf = Buffer.alloc(0);
  let fragments = [];
  const finish = () => {
    if (ws.closed) return;
    ws.closed = true;
    ws.onclose?.();
  };

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        len = big > BigInt(maxPayload) ? maxPayload + 1 : Number(big);
        off = 10;
      }
      if (len > maxPayload || !masked) return ws.close(len > maxPayload ? 1009 : 1002);
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);

      if (opcode === 0x8) return ws.close(1000);
      if (opcode === 0x9) {
        socket.write(frame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        const total = fragments.reduce((n, f) => n + f.length, 0);
        if (total > maxPayload) return ws.close(1009);
        if (fin) {
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          ws.onmessage?.(text);
        }
        continue;
      }
      return ws.close(1003); // binary or unknown
    }
  });
  socket.on('close', finish);
  socket.on('error', finish);
  return ws;
}

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}
