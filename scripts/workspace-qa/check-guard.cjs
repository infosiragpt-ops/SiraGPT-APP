'use strict';

// No sockets, host lookup or providers. Exercise the preloader against a
// recording transport so even the negative control cannot send a request.
const assert = require('node:assert/strict');
const net = require('node:net');
let delivered = 0;
net.Socket.prototype.connect = function () { delivered++; return this; };
require('./loopback.cjs');

const socket = new net.Socket();
for (const args of [[80, 'localhost'], [{ port: 80, host: '127.0.0.1' }], [[{ host: '::1' }]]]) {
  assert.equal(socket.connect(...args), socket);
}
assert.equal(delivered, 3);
for (const args of [[80, 'outside.invalid'], [{ port: 80, host: '192.0.2.1' }], [[{ hostname: 'other.invalid' }]]]) {
  const blocked = new net.Socket();
  blocked.on('error', error => assert.equal(error.code, 'ENETUNREACH'));
  assert.equal(blocked.connect(...args), blocked);
}
assert.equal(delivered, 3);
