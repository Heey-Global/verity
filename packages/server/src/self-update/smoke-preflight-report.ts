import type { PreflightCheck, PreflightReport } from './preflight.js';

function fail(message: string): never {
  throw new Error(`live self-update smoke failed: ${message}`);
}

/**
 * The preflight report the failed container printed, recovered from its logs.
 *
 * `JSON.stringify(report, null, 2)` is the entrypoint's only stdout write, so
 * the document opens on a line that is exactly `{` and closes on one that is
 * exactly `}`. Anchoring on those keeps a brace inside some earlier log line
 * out of the parse.
 */
export function preflightReport(diagnostics: string): PreflightReport {
  const lines = diagnostics.split('\n').map((line) => line.trimEnd());
  const start = lines.lastIndexOf('{');
  const end = lines.lastIndexOf('}');
  if (start < 0 || end <= start) fail(`preflight failure carried no report:\n${diagnostics}`);
  const body = lines.slice(start, end + 1).join('\n');
  try {
    return JSON.parse(body) as PreflightReport;
  } catch (error) {
    fail(`preflight report did not parse (${String(error)}):\n${body}`);
  }
}

export function preflightCheck(report: PreflightReport, name: string): PreflightCheck {
  const check = report.checks.find((item) => item.name === name);
  if (check === undefined) {
    fail(`preflight report carries no ${name} check: ${JSON.stringify(report.checks)}`);
  }
  return check;
}
