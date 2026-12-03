import { readFileSync } from 'node:fs';
import { buildSchema, type GraphQLObjectType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { ONBOARDING_FIELDS, VERIFIED_FIELDS, schemaPath } from '../src/graphql/index.js';
import * as matching from '../gen/chronos/matching/v1/matching.js';

/** Reporting after a match ends (ADR-0031 i, approved 2026-12-03). */
const schema = buildSchema(readFileSync(schemaPath, 'utf8'));
const PROTO = readFileSync(
  new URL('../proto/chronos/matching/v1/matching.proto', import.meta.url),
  'utf8',
);
const fieldsOf = (name: string) =>
  [
    ...(new RegExp(`^message ${name} \\{([^}]*)\\}`, 'm').exec(PROTO)?.[1] ?? '').matchAll(
      /^\s+(?:repeated )?([\w.]+) (\w+) = \d+;/gm,
    ),
  ].map((m) => m[2]);

describe('past matches contract (ADR-0031 i)', () => {
  it('lists ended matches with the id and the other member only, never who ended it or why', () => {
    expect(fieldsOf('PastMatch')).toEqual(['match_id', 'other_account_id', 'cursor']);
    expect(fieldsOf('GetReportableMatchResponse')).toEqual(['other_account_id']);
    expect(PROTO).toMatch(/rpc ListPastMatches\(ListPastMatchesRequest\)/);
    expect(PROTO).toMatch(/rpc GetReportableMatch\(GetReportableMatchRequest\)/);
  });

  it('adds first names through profile, which asks matching itself', () => {
    const profile = readFileSync(
      new URL('../proto/chronos/profile/v1/profile.proto', import.meta.url),
      'utf8',
    );
    expect(/^message PastMatchName \{([^}]*)\}/m.exec(profile)?.[1]).not.toMatch(
      /account_id|photo|ended|reason/,
    );
    expect(/^message ListPastMatchNamesRequest \{([^}]*)\}/m.exec(profile)?.[1]).not.toMatch(
      /match_ids|account_ids/,
    );
  });

  it('gives the app a first name and the match id, and nothing else', () => {
    const type = schema.getType('PastMatch') as GraphQLObjectType;
    expect(Object.keys(type.getFields())).toEqual(['id', 'displayName']);
    const field = schema.getQueryType()?.getFields()['pastMatches'];
    expect(String(field?.type)).toBe('PastMatchConnection!');
  });

  it('needs only a signed-in member, like reporting itself', () => {
    expect(VERIFIED_FIELDS).not.toContain('pastMatches');
    expect(ONBOARDING_FIELDS).not.toContain('pastMatches');
  });

  it('round-trips a page of past matches', () => {
    const page = matching.ListPastMatchesResponse.fromPartial({
      pastMatches: [{ matchId: 'm1', otherAccountId: 'b', cursor: 'c1' }],
      nextPageToken: 'c1',
    });
    expect(
      matching.ListPastMatchesResponse.decode(
        matching.ListPastMatchesResponse.encode(page).finish(),
      ),
    ).toEqual(page);
  });
});
