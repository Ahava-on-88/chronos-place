import { readFileSync } from 'node:fs';
import { buildSchema, type GraphQLInputObjectType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { REPORT_EVIDENCE_INFO, REPORT_LIMITS } from '../src/chat/index.js';
import { VERIFIED_FIELDS, schemaPath } from '../src/graphql/index.js';
import * as moderation from '../gen/chronos/moderation/v1/moderation.js';

const PROTO = readFileSync(
  new URL('../proto/chronos/moderation/v1/moderation.proto', import.meta.url),
  'utf8',
);
const fieldsOf = (name: string) =>
  [
    ...(new RegExp(`^message ${name} \\{([^}]*)\\}`, 'm').exec(PROTO)?.[1] ?? '').matchAll(
      /^\s+(?:repeated )?([\w.]+) (\w+) = \d+;/gm,
    ),
  ].map((m) => [m[1], m[2]]);

describe('moderation contract (ADR-0031)', () => {
  it('round-trips a report with sealed evidence bytes unchanged', () => {
    const request = moderation.SubmitReportRequest.fromPartial({
      reportId: 'r-1',
      reporterAccountId: 'a',
      subjectAccountId: 'b',
      matchId: 'm',
      category: moderation.ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
      evidence: { keyId: 'k1', ciphertext: Buffer.from([1, 2, 255]) },
    });
    expect(
      moderation.SubmitReportRequest.decode(
        moderation.SubmitReportRequest.encode(request).finish(),
      ),
    ).toEqual(request);
  });

  it('carries evidence as opaque bytes only, never a note, text or a severity from the caller', () => {
    expect(fieldsOf('SealedEvidence')).toEqual([
      ['string', 'key_id'],
      ['bytes', 'ciphertext'],
    ]);
    const names = fieldsOf('SubmitReportRequest').map(([, n]) => n);
    for (const banned of ['note', 'text', 'body', 'messages', 'severity'])
      expect(names).not.toContain(banned);
  });

  it('closes reports with reason codes only, never free text a moderator could type (M5.1)', () => {
    expect(fieldsOf('ResolveReportRequest')).toEqual([
      ['string', 'report_id'],
      ['string', 'staff_id'],
      ['Action', 'action'],
      ['Reason', 'reason'],
      ['int32', 'suspend_days'],
      ['string', 'photo_id'],
    ]);
  });

  it('takes no plaintext from the app, and never needs the selfie check', () => {
    const schema = buildSchema(readFileSync(schemaPath, 'utf8'));
    const input = schema.getType('ReportInput') as GraphQLInputObjectType;
    expect(Object.keys(input.getFields()).sort()).toEqual(
      ['block', 'category', 'evidence', 'id', 'matchId'].sort(),
    );
    expect(VERIFIED_FIELDS).not.toContain('report');
    expect(VERIFIED_FIELDS).not.toContain('moderationKey');
  });

  it('holds the approved limits and a versioned HPKE info string', () => {
    expect(REPORT_LIMITS).toEqual({ maxMessages: 20, maxEvidenceBytes: 262_144, perHour: 10 });
    expect(REPORT_EVIDENCE_INFO).toMatch(/\/1$/);
  });
});
