'use strict';

/**
 * Graceful-shutdown unit tests against a real HTTP server. These run the
 * drain logic in-process so they work on every platform (Windows cannot
 * deliver POSIX signals to a child process; that case is covered separately
 * and skipped there).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createShutdownHandler } = require('../src/shutdown');
const { createLogger } = require('../src/logger');
const { memoryStream } = require('./helpers');

function testLogger() {
  const stream = memoryStream();
  return {
    stream,
    logger: createLogger({ level: 'debug', service: 'test', version: '0.0.0', environment: 'test', stream }),
  };
}

/** Server with a deliberately slow endpoint, so a request is in flight. */
function slowServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('an in-flight request completes before the process exits 0', async () => {
  const { logger, stream } = testLogger();
  const exits = [];

  const server = await slowServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    }, 150);
  });
  const { port } = server.address();

  const { shutdown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: 5000,
    exit: (code) => exits.push(code),
  });

  // Start the request, then shut down while it is still running.
  const inFlight = fetch(`http://127.0.0.1:${port}/`).then((r) => r.json());
  await new Promise((r) => setTimeout(r, 30));

  await shutdown('SIGTERM');

  assert.deepEqual(await inFlight, { ok: true }, 'the in-flight request must not be cut off');
  assert.deepEqual(exits, [0], 'clean drain must exit 0');

  const messages = stream.records().map((r) => r.msg);
  assert.ok(messages.includes('shutdown initiated'));
  assert.ok(messages.includes('shutdown complete'));
});

test('new connections are refused after shutdown starts', async () => {
  const { logger } = testLogger();
  const server = await slowServer((req, res) => res.end('ok'));
  const { port } = server.address();

  const { shutdown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: 1000,
    exit: () => {},
  });

  await shutdown('SIGTERM');

  await assert.rejects(
    () => fetch(`http://127.0.0.1:${port}/`),
    'the listener must be closed',
  );
});

test('a stuck client cannot block shutdown past the deadline', async () => {
  const { logger, stream } = testLogger();
  const exits = [];

  // Never responds: simulates a client that holds the socket open forever.
  const server = await slowServer(() => {});
  const { port } = server.address();

  const { shutdown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: 100,
    exit: (code) => exits.push(code),
  });

  const stuck = fetch(`http://127.0.0.1:${port}/`).catch(() => 'aborted');
  await new Promise((r) => setTimeout(r, 20));

  await shutdown('SIGTERM');
  await stuck;

  assert.deepEqual(exits, [1], 'the deadline must force a non-zero exit');
  assert.ok(stream.records().some((r) => r.msg === 'graceful shutdown timed out, forcing exit'));
});

test('a repeated signal is ignored instead of starting a second drain', async () => {
  const { logger, stream } = testLogger();
  const exits = [];
  const server = await slowServer((req, res) => res.end('ok'));

  const { shutdown, isShuttingDown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: 1000,
    exit: (code) => exits.push(code),
  });

  assert.equal(isShuttingDown(), false);
  const first = shutdown('SIGTERM');
  assert.equal(isShuttingDown(), true);
  await shutdown('SIGINT');
  await first;

  assert.deepEqual(exits, [0], 'only one exit call for two signals');
  assert.ok(stream.records().some((r) => r.msg === 'shutdown already in progress'));
});

test('shutdown hooks run once, after the drain', async () => {
  const { logger } = testLogger();
  let drained = 0;
  const server = await slowServer((req, res) => res.end('ok'));

  const { shutdown } = createShutdownHandler({
    server,
    logger,
    shutdownTimeoutMs: 1000,
    exit: () => {},
    onDrain: () => {
      drained += 1;
    },
  });

  await shutdown('SIGTERM');
  assert.equal(drained, 1);
});
