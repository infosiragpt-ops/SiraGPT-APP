'use strict';

/** The tests load this into the engine's process: it may not open a connection or a port, nor start a program. */

const childProcess = require('node:child_process');
const dgram = require('node:dgram');
const dns = require('node:dns');
const { syncBuiltinESMExports } = require('node:module');
const net = require('node:net');

function forbid(object, name) {
  object[name] = (first) => {
    console.error(`FORBIDDEN ${name} ${JSON.stringify(first)}`);
    throw new Error(`the engine may not use ${name}`);
  };
}
forbid(net.Socket.prototype, 'connect');
forbid(net.Server.prototype, 'listen');
forbid(dgram, 'createSocket');
forbid(dns, 'lookup');
for (const name of ['spawn', 'fork', 'exec', 'execFile', 'spawnSync', 'execSync', 'execFileSync']) forbid(childProcess, name);
syncBuiltinESMExports();
