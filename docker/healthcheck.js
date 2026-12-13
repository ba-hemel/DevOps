'use strict';

/**
 * Container HEALTHCHECK probe.
 *
 * Runs inside the distroless runtime, which has no shell, no curl and no wget,
 * so the check is plain Node using the bundled global fetch. Exit 0 = healthy,
 * exit 1 = unhealthy (Docker then marks the container unhealthy and, under a
 * Kubernetes-free setup, an operator/restart policy can act on it).
 *
 * Usage is descriptive on failure: the reason goes to stderr so
 * `docker inspect --format '{{json .State.Health}}'` shows something useful.
 */

const port = Number(process.env.PORT || 3000);
const timeoutMs = Number(process.env.HEALTHCHECK_TIMEOUT_MS || 2000);
const url = `http://127.0.0.1:${port}/health`;

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);

fetch(url, { signal: controller.signal })
  .then(async (res) => {
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`/health returned ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    }
    const body = await res.json();
    if (body.status !== 'ok') throw new Error(`/health status was "${body.status}"`);
    process.exit(0);
  })
  .catch((err) => {
    process.stderr.write(`healthcheck failed: ${err.message}\n`);
    process.exit(1);
  })
  .finally(() => clearTimeout(timer));
