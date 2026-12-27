'use strict';

// Requiring it cuts every connection of this process that is not to this same
// machine: what a test forgot to give a double fails at once with the address in
// its error, instead of asking a real service, waiting for it, and passing or
// failing by what the network answers that day.

const dns = require('node:dns');
const net = require('node:net');

const LOCAL = /^(?:localhost|127(?:\.\d{1,3}){3}|::1?|0\.0\.0\.0)$/i;
const refused = (host) => Object.assign(new Error(`This test has no double for ${host}`), { code: 'ENOTFOUND', hostname: host });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function onlyThisMachine(...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args; // net.connect gives them already gathered
  const host = first && typeof first === 'object' ? first.host : second;
  if (typeof host !== 'string' || LOCAL.test(host)) return connect.apply(this, args); // a port of this machine, or the path of a socket
  process.nextTick(() => this.destroy(refused(host)));
  return this;
};

const lookup = dns.lookup;
dns.lookup = function onlyThisMachine(host, options, callback = options) {
  if (!host || LOCAL.test(host) || net.isIP(host)) return lookup.call(this, host, options, callback);
  process.nextTick(callback, refused(host));
  return {};
};

const { lookup: lookupPromise } = dns.promises;
dns.promises.lookup = async (host, options) => {
  if (!host || LOCAL.test(host) || net.isIP(host)) return lookupPromise(host, options);
  throw refused(host);
};
