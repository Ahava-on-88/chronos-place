import { describe, expect, it } from 'vitest';
import { SEVERITY } from '../src/reports/report-store.js';

describe('severity (ADR-0031 c, approved)', () => {
  it('ranks threats to out someone and possible minors highest', () => {
    expect(SEVERITY).toEqual({
      outing_threat: 'critical',
      underage: 'critical',
      harassment: 'high',
      scam: 'high',
      fake: 'medium',
      other: 'low',
    });
  });
});
