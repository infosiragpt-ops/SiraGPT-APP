'use strict';

// Test-only replacement for X11. The actual noVNC client receives raw RGBA
// frames over a local WebSocket. No production endpoints are reachable.
const { WebSocketServer } = require('ws');

function panelRfb(server, path) {
  if (process.env.NODE_ENV !== 'test' || server.address()?.address !== '127.0.0.1') throw Error('loopback test only');
  const wss = new WebSocketServer({
    server, path, maxPayload: 65536, perMessageDeflate: false,
    verifyClient: ({ origin, req }) => req.socket.remoteAddress === '127.0.0.1' &&
      /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin),
  });
  wss.on('connection', attach);
  let send;
  let size = [1024, 768];
  const clicks = [];
  const errors = [];
  let requests = 0;
  let sessions = 0;
  function attach(channel) {
    sessions++;
    channel.on('error', () => errors.push('socket'));
    let phase = 0;
    let pressed = false;
    let incoming = Buffer.alloc(0);
    const emit = value => channel.send(value);
    send = emit;
    channel.on('close', () => { if (send === emit) send = undefined; });
    channel.on('message', message => {
      try {
        const data = Buffer.from(message);
        if (phase === 0) {
          if (data.toString('ascii') !== 'RFB 003.008\n') throw Error('version');
          emit(Buffer.from([1, 1]));
        } else if (phase === 1) {
          if (data.length !== 1 || data[0] !== 1) throw Error('security');
          emit(Buffer.alloc(4));
        } else if (phase === 2) {
          const init = Buffer.alloc(24);
          init.writeUInt16BE(size[0], 0);
          init.writeUInt16BE(size[1], 2);
          init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16], 4);
          const name = Buffer.from('Atlas QA');
          init.writeUInt32BE(name.byteLength, 20);
          emit(Buffer.concat([init, name]));
        } else {
          incoming = Buffer.concat([incoming, data]);
          while (incoming.length) {
            const type = incoming[0];
            if ((type === 2 && incoming.length < 4) || (type === 6 && incoming.length < 8)) break;
            const length = type === 0 ? 20 : type === 2 ? 4 + incoming.readUInt16BE(2) * 4 :
              type === 3 ? 10 : type === 4 ? 8 : type === 5 ? 6 :
                type === 6 ? 8 + Math.abs(incoming.readInt32BE(4)) : 0;
            if (!length || length > 65_536) throw Error('message');
            if (incoming.length < length) break;
            if (type === 3) requests++;
            if (type === 5) {
              const down = Boolean(incoming[1] & 1);
              if (down && !pressed) clicks.push({ x: incoming.readUInt16BE(2), y: incoming.readUInt16BE(4) });
              pressed = down;
            }
            incoming = incoming.subarray(length);
          }
          return;
        }
        phase++;
      } catch {
        errors.push('Unexpected RFB message in phase ' + phase);
      }
    });
    emit(Buffer.from('RFB 003.008\n'));
  }

  function draw(frame) {
    if (!send || requests < 1 || frame.rgba.length !== frame.width * frame.height * 4) throw Error('No ready local display');
    const rectangle = encoding => {
      const rect = Buffer.alloc(12);
      rect.writeUInt16BE(frame.width, 4);
      rect.writeUInt16BE(frame.height, 6);
      rect.writeInt32BE(encoding, 8);
      return rect;
    };
    const resized = frame.width !== size[0] || frame.height !== size[1];
    size = [frame.width, frame.height];
    const header = Buffer.from([0, 0, 0, resized ? 2 : 1]);
    const data = [header, ...(resized ? [rectangle(-223)] : []), rectangle(0), frame.rgba];
    send(Buffer.concat(data));
  }

  return {
    draw,
    status: () => ({ requests, sessions, clicks, errors }),
    close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}

module.exports = { panelRfb };
