'use strict';

/**
 * Branches in shutdown.js and config.js that the happy-path suites cannot
 * reach: server.close() erroring, and a server without closeAllConnections.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createShutdownHandler } = require('../src/shutdown');
const { readEnv } = require('../src/config');
const { createLogger } = require('../src/logger');
const { memoryStream } = require('./helpers');

function testLogger() {
  const stream = memoryStream();
  return {
    stream,
    logger: createLogger({ level: 'debug', service: 's', version: '1', environment: 't', stream }),
  };
}

test('an error from server.close() exits non-zero', async () => {
  const { logger, stream } = testLogger();
  const exits = [];
  const closed = new Error('listener already closed');

  const fakeServer = { close: (cb) => cb(closed) };

  const { shutdown } = createShutdownHandler({
    server: fakeServer,
    logger,
    shutdownTimeoutMs: 1000,
    exit: (code) => exits.push(code),
  });

  assert.equal(await shutdown('SIGTERM'), false);
  assert.deepEqual(exits, [1]);
  assert.ok(stream.records().some((r) => r.msg === 'error while closing server'));
});

test('a server without closeAllConnections is still drained', async () => {
  const { logger } = testLogger();
  const exits = [];
  let drained = false;

  // Older/partial server stubs do not expose closeAllConnections.
  const fakeServer = { close: (cb) => cb() };

  const { shutdown } = createShutdownHandler({
    server: fakeServer,
    logger,
    shutdownTimeoutMs: 1000,
    exit: (code) => exits.push(code),
    onDrain: () => {
      drained = true;
    },
  });

  assert.equal(await shutdown('SIGTERM'), true);
  assert.deepEqual(exits, [0]);
  assert.equal(drained, true);
});

test('a negative SHUTDOWN_TIMEOUT_MS is rejected', () => {
  assert.throws(() => readEnv({ SHUTDOWN_TIMEOUT_MS: '-1' }), /SHUTDOWN_TIMEOUT_MS/);
});

test('an empty ENVIRONMENT is rejected', () => {
  assert.throws(() => readEnv({ ENVIRONMENT: '   ' }), /ENVIRONMENT must be a non-empty string/);
});
