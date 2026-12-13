'use strict';

/**
 * Coverage for the entrypoint module itself: failFast()'s JSON fatal record
 * and main()'s wiring (listen, log, error handler, signal registration).
 *
 * main() is called in-process with an injected env so it is measurable;
 * the child-process behaviour is covered by lifecycle.test.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const serverModule = require('../src/server');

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

test('failFast writes a JSON fatal record and exits EX_CONFIG', async (t) => {
  const written = [];
  const exits = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  const origExit = process.exit;
  const origListeners = process.listenerCount('SIGTERM');

  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  process.exit = (code) => {
    exits.push(code);
    return undefined;
  };

  // main() runs synchronously until listen(); with bad config it exits first.
  serverModule.main({ PORT: 'nonsense' });

  process.stderr.write = origWrite;
  process.exit = origExit;
  t.after(() => {
    assert.equal(process.listenerCount('SIGTERM'), origListeners, 'no signal handlers leaked');
  });

  assert.deepEqual(exits, [serverModule.EX_CONFIG]);
  const [record] = written.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(record.level, 'fatal');
  assert.equal(record.msg, 'invalid configuration');
  assert.match(record.errors[0], /PORT/);
});

test('main() listens, logs, serves, and registers signal handlers', async (t) => {
  const port = await freePort();
  const handle = serverModule.main({
    PORT: String(port),
    HOST: '127.0.0.1',
    LOG_LEVEL: 'debug',
    ENVIRONMENT: 'test',
    APP_VERSION: '4.5.6',
  });
  t.after(() => new Promise((resolve) => handle.server.close(resolve)));

  assert.ok(handle, 'main() must return a handle on valid config');
  assert.equal(handle.config.port, port);

  // The returned logger writes to real stdout; assert on behaviour instead:
  // an HTTP request works and the app carries the injected version.
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).version, '4.5.6');

  assert.equal(typeof handle.shutdown, 'function');
  assert.ok(process.listenerCount('SIGTERM') >= 1);
  assert.ok(process.listenerCount('SIGINT') >= 1);
});
