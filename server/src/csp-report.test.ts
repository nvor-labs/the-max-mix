// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseCspReport } from './csp-report.ts';

describe('parseCspReport', () => {
  it("reads report-uri's kebab-case fields", () => {
    const report = {
      'csp-report': {
        'violated-directive': 'img-src',
        'blocked-uri': 'https://images.example/a.png?x=1',
        'source-file': 'https://app.example/main.js?v=2',
        'line-number': 12
      }
    };
    expect(parseCspReport(report)).toEqual([
      {
        disposition: 'report',
        directive: 'img-src',
        blocked: 'https://images.example',
        source: 'https://app.example/main.js:12'
      }
    ]);
  });

  it("reads the Reporting API's camelCase fields, the violated directive when no effective one is named", () => {
    const report = [
      {
        type: 'csp-violation',
        body: { violatedDirective: 'script-src', blockedURL: 'eval', disposition: 'enforce' }
      },
      { type: 'deprecation', body: {} }
    ];
    expect(parseCspReport(report)).toEqual([
      { disposition: 'enforce', directive: 'script-src', blocked: 'eval', source: '' }
    ]);
  });
});
