'use strict';

/**
 * Structured JSON logger: one JSON object per line on stdout, so the output
 * is directly consumable by Loki/ELK/GCP Logging without a parsing sidecar.
 *
 *   {"level":"info","time":"2026-12-12T15:00:00.000Z","msg":"listening","port":3000}
 *
 * Secrets are never logged: the redaction list strips common credential keys.
 */

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: 100 };
const REDACT = /^(password|passwd|secret|token|authorization|cookie|api[_-]?key|dsn|connection[_-]?string)$/i;

function serialiseError(value) {
  return {
    name: value.name,
    message: value.message,
    stack: value.stack,
  };
}

function redact(value, depth = 0) {
  if (value instanceof Error) return serialiseError(value);
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] = REDACT.test(key) ? '[redacted]' : redact(val, depth + 1);
  }
  return out;
}

function createLogger(options = {}) {
  const { level = 'info', service = 'app', version = '0.0.0', environment = 'development', stream = process.stdout } = options;
  const threshold = LEVELS[String(level).toLowerCase()] ?? LEVELS.info;

  function emit(lvl, msg, fields) {
    if (LEVELS[lvl] < threshold) return;
    const record = {
      level: lvl,
      time: new Date().toISOString(),
      msg: String(msg),
      service,
      version,
      environment,
      pid: process.pid,
      ...(fields ? redact(fields) : {}),
    };

    let line;
    try {
      line = JSON.stringify(record);
    } catch (err) {
      // Never let a bad log field take down the request path.
      line = JSON.stringify({ level: lvl, time: record.time, msg: record.msg, log_error: err.message });
    }
    stream.write(line + '\n');
  }

  const logger = {
    level,
    trace: (msg, f) => emit('trace', msg, f),
    debug: (msg, f) => emit('debug', msg, f),
    info: (msg, f) => emit('info', msg, f),
    warn: (msg, f) => emit('warn', msg, f),
    error: (msg, f) => emit('error', msg, f),
    fatal: (msg, f) => emit('fatal', msg, f),
    // Express-style middleware: one access log line per completed request.
    middleware() {
      return (req, res, next) => {
        const start = process.hrtime.bigint();
        res.on('finish', () => {
          const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
          const fields = {
            method: req.method,
            path: req.originalUrl.split('?')[0],
            status: res.statusCode,
            duration_ms: Math.round(durationMs * 1000) / 1000,
            ip: req.ip,
            user_agent: req.get('user-agent') || undefined,
          };
          if (res.statusCode >= 500) logger.error('request failed', fields);
          else if (res.statusCode >= 400) logger.warn('request rejected', fields);
          else logger.info('request completed', fields);
        });
        next();
      };
    },
  };

  return logger;
}

module.exports = { createLogger, LEVELS };
