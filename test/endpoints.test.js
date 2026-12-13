'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer } = require('./helpers');
const pkg = require('../package.json');

test('GET / returns the greeting contract', async (t) => {
  const srv = await startTestServer({ env: { APP_VERSION: '9.9.9' } });
  t.after(() => srv.close());

  const res = await srv.get('/');

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.deepEqual(res.json, {
    message: 'Hello from DevOps Task!',
    status: 'running',
    version: '9.9.9',
  });
});

test('GET / falls back to the package.json version', async (t) => {
  const srv = await startTestServer({ env: { APP_VERSION: undefined } });
  t.after(() => srv.close());

  assert.equal((await srv.get('/')).json.version, pkg.version);
});

test('GET /health returns 200 and reports uptime', async (t) => {
  const srv = await startTestServer({ env: { ENVIRONMENT: 'stage' } });
  t.after(() => srv.close());

  const res = await srv.get('/health');

  assert.equal(res.status, 200);
  assert.equal(res.json.status, 'ok');
  assert.equal(res.json.environment, 'stage');
  assert.equal(res.json.checks.process, 'ok');
  assert.ok(typeof res.json.uptime_seconds === 'number' && res.json.uptime_seconds >= 0);
  assert.ok(!Number.isNaN(Date.parse(res.json.timestamp)), 'timestamp must be ISO-8601');
});

test('GET /health returns 503 when a dependency check fails', async (t) => {
  const srv = await startTestServer({
    readinessCheck: async () => {
      throw new Error('database unreachable');
    },
  });
  t.after(() => srv.close());

  const res = await srv.get('/health');

  assert.equal(res.status, 503);
  assert.equal(res.json.status, 'error');
  assert.match(res.json.checks.dependencies, /database unreachable/);
});

test('GET /health includes dependency results when the check passes', async (t) => {
  const srv = await startTestServer({ readinessCheck: async () => ({ db: 'ok' }) });
  t.after(() => srv.close());

  const res = await srv.get('/health');

  assert.equal(res.status, 200);
  assert.deepEqual(res.json.checks.dependencies, { db: 'ok' });
});

test('GET /metrics exposes counters and a latency histogram', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  await srv.get('/');
  await srv.get('/health');
  await srv.get('/no-such-route');

  const res = await srv.get('/metrics');

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/plain/);

  for (const needle of [
    '# TYPE http_requests_total counter',
    '# TYPE http_errors_total counter',
    '# TYPE http_request_duration_seconds histogram',
    '# HELP http_requests_total',
    '# HELP http_errors_total',
    '# HELP http_request_duration_seconds',
    'http_request_duration_seconds_bucket{',
    'http_request_duration_seconds_sum{',
    'http_request_duration_seconds_count{',
    'le="+Inf"',
  ]) {
    assert.ok(res.text.includes(needle), `metrics output should include "${needle}"`);
  }
});

test('the request counter and latency histogram actually increment', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  await srv.get('/');
  await srv.get('/');
  await srv.get('/');

  const text = (await srv.get('/metrics')).text;
  const line = text
    .split('\n')
    .find((l) => l.startsWith('http_requests_total{') && l.includes('route="/"') && l.includes('status_code="200"'));

  assert.ok(line, 'expected a series for GET / 200');
  assert.equal(Number(line.split(' ').pop()), 3);

  const countLine = text
    .split('\n')
    .find((l) => l.startsWith('http_request_duration_seconds_count{') && l.includes('route="/"'));
  assert.ok(countLine, 'expected a histogram count for GET /');
  assert.equal(Number(countLine.split(' ').pop()), 3);
});

test('only 4xx/5xx responses move the error counter', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  await srv.get('/'); // 200
  await srv.get('/missing'); // 404
  await srv.get('/missing'); // 404

  const text = (await srv.get('/metrics')).text;
  const errorLines = text.split('\n').filter((l) => l.startsWith('http_errors_total{'));

  assert.equal(errorLines.length, 1, 'only the 404 series should exist');
  assert.match(errorLines[0], /status_code="404"/);
  assert.equal(Number(errorLines[0].split(' ').pop()), 2);
});

test('metrics carry the configured version and environment', async (t) => {
  const srv = await startTestServer({ env: { APP_VERSION: '3.1.4', ENVIRONMENT: 'alpha' } });
  t.after(() => srv.close());

  const text = (await srv.get('/metrics')).text;

  assert.match(text, /app_build_info\{[^}]*version="3\.1\.4"/);
  assert.match(text, /app_build_info\{[^}]*environment="alpha"/);
  assert.match(text, /\} 1$/m);
});

test('scraping /metrics does not inflate the request counters', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  await srv.get('/metrics');
  await srv.get('/metrics');
  await srv.get('/metrics');

  const text = (await srv.get('/metrics')).text;

  assert.ok(!text.includes('route="/metrics"'), 'the scrape endpoint must not be instrumented');
});

test('unmatched paths collapse into a single bounded label', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  for (const p of ['/a', '/b/1', '/c?x=1', '/etc/passwd']) await srv.get(p);

  const text = (await srv.get('/metrics')).text;
  const routes = [...text.matchAll(/http_requests_total\{[^}]*route="([^"]+)"/g)].map((m) => m[1]);

  assert.ok(routes.includes('<unmatched>'));
  assert.ok(!routes.some((r) => r.startsWith('/a') || r.startsWith('/b')), 'raw URLs must never become labels');
});

test('unknown routes return a JSON 404', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());

  const res = await srv.get('/nope');

  assert.equal(res.status, 404);
  assert.deepEqual(res.json, { error: 'Not Found', path: '/nope' });
});
