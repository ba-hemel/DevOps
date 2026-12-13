'use strict';

/**
 * All configuration comes from environment variables, validated once at
 * startup. Anything invalid fails fast with a clear message rather than
 * surfacing as a confusing runtime error later.
 */

const pkg = require('../package.json');

const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'];

/**
 * Parse and validate a plain env object. Pure and synchronous so it can be
 * unit-tested with arbitrary input; throws a ConfigError listing *all*
 * problems, so a bad deploy is fixed in one pass instead of one per restart.
 */
function readEnv(env = {}) {
  const errors = [];

  const rawPort = env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(String(rawPort)) || !Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`PORT must be an integer between 1 and 65535 (got "${rawPort}")`);
  }

  const logLevel = String(env.LOG_LEVEL ?? 'info').toLowerCase();
  if (!LOG_LEVELS.includes(logLevel)) {
    errors.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join('|')} (got "${env.LOG_LEVEL}")`);
  }

  const environment = env.ENVIRONMENT ?? env.NODE_ENV ?? 'development';
  if (typeof environment !== 'string' || environment.trim() === '') {
    errors.push('ENVIRONMENT must be a non-empty string');
  }

  // 0.0.0.0 by default: a container must be reachable from outside the pod.
  const host = env.HOST ?? '0.0.0.0';

  const version = env.APP_VERSION ?? pkg.version;
  const service = env.SERVICE_NAME ?? pkg.name;

  // Grace period for in-flight requests on SIGTERM. Must stay below the
  // orchestrator's own grace period (Kubernetes terminationGracePeriodSeconds).
  const shutdownTimeoutMs = Number(env.SHUTDOWN_TIMEOUT_MS ?? 10000);
  if (!Number.isInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 0) {
    errors.push(
      `SHUTDOWN_TIMEOUT_MS must be a non-negative integer (got "${env.SHUTDOWN_TIMEOUT_MS}")`,
    );
  }

  if (errors.length > 0) {
    const err = new Error(`Invalid configuration:\n  - ${errors.join('\n  - ')}`);
    err.name = 'ConfigError';
    err.details = errors;
    throw err;
  }

  return Object.freeze({
    port,
    host,
    logLevel,
    environment,
    version,
    service,
    shutdownTimeoutMs,
    nodeEnv: env.NODE_ENV ?? 'development',
  });
}

/**
 * Process-wide config, evaluated on first use rather than at require time so
 * importing this module never throws inside a test or a tool.
 */
let cached;
function getConfig() {
  if (!cached) cached = readEnv(process.env);
  return cached;
}

module.exports = { readEnv, getConfig, LOG_LEVELS };
