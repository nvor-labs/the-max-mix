// POST /csp-report: where Chromium sends the app's Content-Security-Policy violations (app-files.ts names it with both
// report-uri and report-to). Each violation becomes one journal line, so a host the policy is missing shows up in
// `journalctl _SYSTEMD_USER_UNIT=kiosk-server.service | grep csp` before the policy is enforced.
//   application/csp-report    report-uri's body: {"csp-report": {"effective-directive", "blocked-uri", …}}
//   application/reports+json  the Reporting API's (report-to): [{"type": "csp-violation", "body": {…}}, …]

/** One violation, as the journal line says it. */
export interface CspViolation {
  /** "report" while the policy is report-only, "enforce" once it blocks. */
  disposition: string;
  directive: string;
  /** The blocked URL's origin, or what the browser says for none ("inline", "eval", "data", …). */
  blocked: string;
  /** The file and line that did it, when the browser says. */
  source: string;
}

/** The media types Chromium sends reports as (application/json too, for a report sent by hand). */
const REPORT_TYPES = new Set(['application/csp-report', 'application/reports+json', 'application/json']);
/** Reports read from one request at most: Chromium batches the Reporting API's. */
const MAX_REPORTS = 20;

/** Whether the request's Content-Type is one a report comes as. */
export function isReportType(contentType = ''): boolean {
  return REPORT_TYPES.has(contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '');
}

/** Text from a report, on one line, of plain characters, cut short. */
function clean(value: unknown, max = 200): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
        .replaceAll(/\p{Cc}+/gu, ' ')
        .trim()
        .slice(0, max)
    : '';
}

/** A blocked URL's origin (the path can carry a token), or the browser's word for what had none. */
function blockedOrigin(value: unknown): string {
  const text = clean(value, 2000);
  if (!text) return 'inline';
  try {
    const url = new URL(text);
    return url.origin === 'null' ? url.protocol.replace(/:$/, '') : url.origin;
  } catch {
    return text.slice(0, 40);
  }
}

/** The file (without its query) and line a violation came from, or ''. */
function sourceOf(file: unknown, line: unknown): string {
  let name = clean(file, 2000);
  try {
    const url = new URL(name);
    name = `${url.origin}${url.pathname}`;
  } catch {
    // Not a URL: kept as it is.
  }
  name = name.slice(0, 200);
  if (!name) return '';
  const at = clean(line, 10);
  return at && at !== '0' ? `${name}:${at}` : name;
}

/** One violation from a report's fields, which report-uri names in kebab-case and the Reporting API in camelCase. */
function violation(fields: Record<string, unknown>, isCamelCase: boolean): CspViolation | null {
  const field = (kebab: string, camel: string): unknown => fields[isCamelCase ? camel : kebab];
  const directive = clean(
    field('effective-directive', 'effectiveDirective') ?? field('violated-directive', 'violatedDirective'),
    60
  );
  if (!directive) return null;
  return {
    disposition: clean(field('disposition', 'disposition'), 10) || 'report',
    directive,
    blocked: blockedOrigin(field('blocked-uri', 'blockedURL')),
    source: sourceOf(field('source-file', 'sourceFile'), field('line-number', 'lineNumber'))
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The violations in a report body of either kind; [] for anything else. */
export function parseCspReport(value: unknown): CspViolation[] {
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_REPORTS)
      .filter(report => isRecord(report) && report['type'] === 'csp-violation' && isRecord(report['body']))
      .map(report => violation((report as { body: Record<string, unknown> }).body, true))
      .filter(found => found !== null);
  }
  if (isRecord(value) && isRecord(value['csp-report'])) {
    const found = violation(value['csp-report'], false);
    return found ? [found] : [];
  }
  return [];
}

/** The journal line's message for a violation: disposition, directive, blocked origin and source:line. */
export function describeViolation(found: CspViolation): string {
  const verb = found.disposition === 'enforce' ? 'blocked' : 'would block';
  const from = found.source ? ` at ${found.source}` : '';
  return `${found.disposition}: ${found.directive} ${verb} ${found.blocked}${from}`;
}
