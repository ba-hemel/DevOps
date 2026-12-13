'use strict';

/**
 * Entrypoint tests: run the real process and assert on its output.
 *
 * POSIX signals cannot be delivered to a child process on Windows (Node maps
 * kill() to TerminateProcess there), so the SIGTERM drain is covered
 * portably in shutdown.test.js and only re-verified end-to-end on POSIX.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const ENTRY = path.join(__dirname, '..', 'src', 'server.js');
const isWindows = process.platform === 'win32';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function startChild(env) {
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = [];
  const err = [];
  child.stdout.on('data', (d) => out.push(String(d)));
  child.stderr.on('data', (d) => err.push(String(d)));
  return { child, out, err };
}

function parseLines(chunks) {
  return chunks
    .join('')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitForLine(out, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = parseLines(out).find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for a log line; got: ${out.join('')}`);
}

test('stdout carries one JSON object per line on startup', async (t) => {
  const port = await freePort();
  const { child, out } = startChild({
    PORT: String(port),
    LOG_LEVEL: 'debug',
    ENVIRONMENT: 'test',
    APP_VERSION: '7.7.7',
  });
  t.after(() => child.kill());

  const listening = await waitForLine(out, (r) => r.msg === 'server listening');
  assert.equal(listening.level, 'info');
  assert.equal(listening.port, port);
  assert.equal(listening.environment, 'test');
  assert.equal(listening.version, '7.7.7');
  assert.equal(listening.log_level, 'debug');
  assert.ok(!Number.isNaN(Date.parse(listening.time)), 'time must be an ISO timestamp');

  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    message: 'Hello from DevOps Task!',
    status: 'running',
    version: '7.7.7',
  });

  const accessLog = await waitForLine(out, (r) => r.msg === 'request completed' && r.path === '/');
  assert.equal(accessLog.method, 'GET');
  assert.equal(accessLog.status, 200);
  assert.equal(typeof accessLog.duration_ms, 'number');
});

test('invalid configuration exits EX_CONFIG with a JSON fatal record', async () => {
  const { child, err } = startChild({ PORT: 'not-a-port' });

  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 78, 'EX_CONFIG');

  const [record] = parseLines(err);
  assert.ok(record, `expected a JSON line on stderr, got: ${err.join('')}`);
  assert.equal(record.level, 'fatal');
  assert.equal(record.msg, 'invalid configuration');
  assert.ok(Array.isArray(record.errors) && record.errors.some((e) => /PORT/.test(e)));
});

test(
  'SIGTERM drains and exits 0',
  { skip: isWindows ? 'POSIX signals are not deliverable to Windows child processes' : false },
  async (t) => {
    const port = await freePort();
    const { child, out, err } = startChild({ PORT: String(port) });
    t.after(() => child.kill());

    await waitForLine(out, (r) => r.msg === 'server listening');

    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    child.kill('SIGTERM');
    const code = await exited;

    assert.equal(code, 0, `expected a clean exit; stderr: ${err.join('')}`);
    assert.equal((await waitForLine(out, (r) => r.msg === 'shutdown initiated')).signal, 'SIGTERM');
    assert.ok(await waitForLine(out, (r) => r.msg === 'shutdown complete'));

    // The listener must be gone.
    await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
  },
);
