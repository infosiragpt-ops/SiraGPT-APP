'use strict';

// Guard direct Node TCP connections during the selected fixture suites.
// This does not isolate native programs, DNS or untrusted test code.
const net = require('node:net');
const connect = net.Socket.prototype.connect;
const allowed = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '::ffff:127.0.0.1']);

net.Socket.prototype.connect = function localConnect(...args) {
  const params = Array.isArray(args[0]) ? args[0] : args;
  const first = params[0];
  const host = typeof first === 'object' ? first?.host || first?.hostname :
    typeof params[1] === 'string' ? params[1] : undefined;
  if (host && !allowed.has(host)) {
    const error = Object.assign(new Error('QA_EXTERNAL_CONNECT_BLOCKED'), { code: 'ENETUNREACH' });
    process.stderr.write('QA_EXTERNAL_CONNECT_BLOCKED\n');
    process.nextTick(() => this.destroy(error));
    return this;
  }
  return connect.apply(this, args);
};
