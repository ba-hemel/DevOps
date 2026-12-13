'use strict';

/**
 * Coverage gate for CI: reads c8's json-summary output and exits non-zero
 * when any metric is below the thresholds in .c8rc.json. c8 enforces the
 * same thresholds itself on Linux agents; this check makes the gate visible
 * in the Jenkins log and also works on agent OSes where c8's check is flaky.
 */

const summary = require('../coverage/coverage-summary.json').total;
const need = { lines: 90, statements: 90, functions: 90, branches: 85 };

const bad = Object.entries(need)
  .filter(([metric, min]) => (summary[metric]?.pct ?? 0) < min)
  .map(([metric, min]) => `${metric} ${summary[metric].pct.toFixed(2)}% < ${min}%`);

if (bad.length > 0) {
  console.error(`Coverage below threshold: ${bad.join(', ')}`);
  process.exit(1);
}

console.log(`Coverage OK: ${Object.entries(need)
  .map(([metric]) => `${metric} ${summary[metric].pct.toFixed(2)}%`)
  .join(', ')}`);