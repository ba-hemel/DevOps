'use strict';

/**
 * Smoke contract check. Run inside the built container (Jenkins smoke stage:
 * docker cp + docker exec) or locally:
 *   node scripts/smoke-check.js [http://host:port]
 * distroless has no curl; Node's global fetch is the probe. Exit 0 = contract OK.
 */

const base = process.argv[2] || 'http://127.0.0.1:3000';

async function get(path) {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.text() };
}

const failures = [];

(async () => {
  const root = await get('/');
  if (root.status !== 200) failures.push(`/: HTTP ${root.status}`);
  else {
    const j = JSON.parse(root.body);
    if (j.message !== 'Hello from DevOps Task!') failures.push('/: bad message');
    if (j.status !== 'running') failures.push('/: bad status');
    if (!j.version) failures.push('/: missing version');
  }

  const health = await get('/health');
  if (health.status !== 200) failures.push(`/health: HTTP ${health.status}`);
  else if (JSON.parse(health.body).status !== 'ok') failures.push('/health: not ok');

  const m = await get('/metrics');
  if (m.status !== 200) failures.push(`/metrics: HTTP ${m.status}`);
  else if (
    !/ ^# TYPE http_requests_total counter $/m.test(m.body) ||
    !/^http_errors_total\{/m.test(m.body) ||
    !/ ^# TYPE http_request_duration_seconds histogram $/m.test(m.body)
  ) {
    failures.push('/metrics: missing http_requests_total / http_errors_total / latency histogram');
  }

  if (failures.length) {
    console.error('smoke FAIL: ' + failures.join('; '));
    process.exit(1);
  }
  console.log('smoke OK: GET /, /health, /metrics all pass');
})().catch((e) => { console.error('smoke error: ' + e.message); process.exit(1); });
