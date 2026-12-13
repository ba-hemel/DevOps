'use strict';

/** Shared test helpers: build an app on an ephemeral port, capture logs. */

const { createLogger } = require('../src/logger');
const { createMetrics } = require('../src/metrics');
const { createApp } = require('../src/app');
const { readEnv } = require('../src/config');

/** In-memory stdout replacement so tests can assert on the JSON lines. */
function memoryStream() {
  const lines = [];
  const stream = {
    write(chunk) {
      String(chunk)
        .split('\n')
        .filter(Boolean)
        .forEach((line) => lines.push(line));
      return true;
    },
    lines,
    records() {
      return lines.map((l) => JSON.parse(l));
    },
    reset() {
      lines.length = 0;
    },
  };
  return stream;
}

/**
 * Build an isolated app (fresh registry per call, so counters never leak
 * between tests) listening on a random port.
 */
async function startTestServer(overrides = {}) {
  // PORT is validated at startup, so pass a valid-but-unused value: the test
  // server always binds an ephemeral port via app.listen(0).
  const config = readEnv({ ...process.env, PORT: '3000', ...overrides.env });
  const stream = memoryStream();
  const logger = createLogger({
    level: config.logLevel,
    service: config.service,
    version: config.version,
    environment: config.environment,
    stream,
  });
  const metrics = createMetrics({ service: config.service, version: config.version });
  const app = createApp({ config, logger, metrics, readinessCheck: overrides.readinessCheck });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  return {
    config,
    logger,
    metrics,
    app,
    server,
    stream,
    baseUrl: `http://127.0.0.1:${port}`,
    async get(pathname) {
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: res.status, headers: res.headers, text, json };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { startTestServer, memoryStream };
