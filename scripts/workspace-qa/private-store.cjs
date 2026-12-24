'use strict';

// Launch only brand-new services in a private directory. No host, port,
// passwords, URLs, database names or service handles supplied by the user.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const backend = path.resolve(__dirname, '../../backend');
const load = createRequire(path.join(backend, 'package.json'));

function tempService(t, name) {
  if (process.platform !== 'linux' || !process.getuid?.()) {
    throw Error('Run these checks as an unprivileged Linux user.');
  }
  // Short fixed parent keeps Unix socket paths below sun_path and permits
  // passing managed options to pg_ctl without interpolating input.
  const dir = fs.mkdtempSync('/tmp/sira-' + name + '-');
  const env = { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', TZ: 'UTC' };
  const finish = stop => {
    let closed = false;
    function cleanup() {
      if (closed) return;
      stop();
      closed = true;
      fs.rmSync(dir, { recursive: true, force: true });
    }
    process.once('exit', cleanup);
    t.after(() => { cleanup(); process.removeListener('exit', cleanup); });
  };
  return { dir, env, finish };
}

function clientFor(connection) {
  const alternate = process.env.SIRA_QA_PRISMA_DIR;
  if (!alternate) {
    const { PrismaClient } = load('@prisma/client');
    const url = new URL('postgresql://localhost/' + connection.database);
    url.username = connection.user;
    url.searchParams.set('host', connection.host);
    url.searchParams.set('connection_limit', String(connection.max));
    return new PrismaClient({ datasources: { db: { url: url.href } } });
  }
  if (!path.isAbsolute(alternate)) throw Error('Use an absolute path to the isolated Prisma compiler fixture.');
  const compiler = createRequire(path.join(alternate, 'package.json'));
  const { PrismaClient, Prisma } = compiler('@prisma/client');
  if (Prisma.prismaVersion.client !== load('@prisma/client/package.json').version) {
    throw Error('Use the same Prisma client version in both fixtures.');
  }
  const { PrismaPg } = compiler('@prisma/adapter-pg');
  return new PrismaClient({ adapter: new PrismaPg(connection) });
}

// Capabilities for this process only. The offline HTTP fixture may connect
// to the exact socket which created its own temporary client.
const privateSockets = new WeakMap();
function ownsPgSocket(client, address) {
  return typeof address === 'string' && address === privateSockets.get(client);
}

async function postgres(t) {
  const { Client } = load('pg');
  const { dir, env, finish } = tempService(t, 'pg');
  const data = path.join(dir, 'cluster');
  const command = (binary, args) => execFileSync(binary, args, { cwd: dir, env, timeout: 45_000, encoding: 'utf8' });
  let launched = false;
  finish(() => {
    if (launched && fs.existsSync(path.join(data, 'postmaster.pid'))) {
      command('pg_ctl', ['-D', data, '-m', 'fast', '-t', '25', '-w', 'stop']);
    }
  });
  command('initdb', ['-D', data, '--no-locale', '--encoding=UTF8', '--auth-local=peer', '--auth-host=reject', '--no-sync']);
  launched = true;
  command('pg_ctl', ['-D', data, '-w', '-t', '25', '-l', path.join(dir, 'postgres.log'), '-o',
    "-h '' -k " + dir + ' -c jit=off -c unix_socket_permissions=0700 -c max_connections=60 -c shared_buffers=24MB', 'start']);

  const base = { host: dir, port: 5432, user: os.userInfo().username, database: 'postgres', max: 8 };
  const admin = new Client(base);
  await admin.connect();
  try {
    const { rows: [info] } = await admin.query("SELECT current_setting('server_version') AS version, inet_server_addr() IS NULL AS private");
    if (!info.private) throw Error('Expected a private Unix socket.');
    t.diagnostic('PostgreSQL ' + info.version + (process.env.SIRA_QA_PRISMA_DIR ? ' + PrismaPg' : ' + native Prisma'));
  } finally { await admin.end(); }

  return async (test, name) => {
    if (!/^[a-z_][a-z_0-9]{0,40}$/.test(name)) throw Error('Invalid fixture database');
    const root = new Client(base);
    await root.connect();
    try { await root.query('CREATE DATABASE "' + name + '"'); }
    finally { await root.end(); }
    const connection = { ...base, database: name };
    const sql = new Client(connection);
    await sql.connect();
    const db = clientFor(connection);
    test.after(async () => { await db.$disconnect(); await sql.end(); });
    await sql.query('CREATE EXTENSION vector');
    const [info] = await db.$queryRawUnsafe(
      "SELECT current_database()::text AS db, inet_server_addr() IS NULL AS private, extversion FROM pg_extension WHERE extname = 'vector'");
    if (!info.private || info.db !== name) throw Error('Unexpected Prisma fixture connection.');
    test.diagnostic('pgvector ' + info.extversion);
    privateSockets.set(db, path.join(dir, '.s.PGSQL.5432'));
    test.after(() => privateSockets.delete(db));
    return { sql, db, pgSocket: dir, client: () => clientFor(connection) };
  };
}

async function redis(t) {
  const Redis = load('ioredis');
  const { dir, env, finish } = tempService(t, 'redis');
  const socket = path.join(dir, 'redis.sock');
  const child = spawn('redis-server', [
    '--dir', dir, '--port', '0', '--unixsocket', socket, '--unixsocketperm', '700',
    '--daemonize', 'no', '--protected-mode', 'yes', '--save', '', '--appendonly', 'no',
  ], { env, cwd: dir, stdio: 'ignore' });
  let startupError;
  child.on('error', error => { startupError = error; });
  finish(() => {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      try {
        execFileSync('redis-cli', ['-s', socket, 'shutdown', 'nosave'], { env, cwd: dir, timeout: 3_000 });
      } finally {
        if (!child.killed) child.kill('SIGTERM');
      }
    }
  });
  const connect = () => new Redis({ path: socket, maxRetriesPerRequest: null, connectTimeout: 3_000 });
  for (let i = 0; !fs.existsSync(socket); i++) {
    if (startupError || child.exitCode !== null || i >= 300) throw startupError || Error('Private Redis did not start.');
    await delay(20);
  }
  const client = connect();
  try {
    const info = await client.info('server');
    if (!/^tcp_port:0\r?$/m.test(info) || Number(info.match(/^process_id:(\d+)/m)?.[1]) !== child.pid) {
      throw Error('Expected our own socket-only Redis process.');
    }
    t.diagnostic('Redis ' + info.match(/^redis_version:([\d.]+)/m)?.[1]);
  } finally { client.disconnect(); }
  return connect;
}

function isolatedClient(socket, database) {
  if (process.env.NODE_ENV !== 'test' || typeof process.send !== 'function' ||
      !/^\/tmp\/sira-pg-[a-zA-Z0-9]{6}$/.test(socket) || !fs.lstatSync(socket).isDirectory() ||
      fs.statSync(socket).uid !== process.getuid() || (fs.statSync(socket).mode & 0o077) !== 0 ||
      !fs.lstatSync(path.join(socket, '.s.PGSQL.5432')).isSocket()) {
    throw Error('Expected a private PostgreSQL fixture.');
  }
  return clientFor({ host: socket, port: 5432, user: os.userInfo().username, database, max: 5 });
}

function agentClient(socket) {
  const client = isolatedClient(socket, 'agent_shared');
  privateSockets.set(client, path.join(socket, '.s.PGSQL.5432'));
  return client;
}

const documentClient = socket => isolatedClient(socket, 'documents');
const memoryClient = socket => isolatedClient(socket, 'memory_browser');
const codingClient = socket => isolatedClient(socket, 'coding_browser');
const recoveryClient = socket => isolatedClient(socket, 'codex_recovery');
module.exports = { backend, load, postgres, ownsPgSocket, agentClient, redis, documentClient, memoryClient, codingClient, recoveryClient };
