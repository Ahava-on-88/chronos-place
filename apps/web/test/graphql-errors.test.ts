import { CombinedGraphQLErrors } from '@apollo/client';
import { describe, expect, it } from 'vitest';
import { codeOf, messageOf } from '@/lib/graphql-errors';

const refused = (message: string, code?: string) =>
  new CombinedGraphQLErrors({
    errors: [{ message, ...(code === undefined ? {} : { extensions: { code } }) }],
  });

describe('gateway errors (Apollo Client 4)', () => {
  it('reads the code and the member-facing message', () => {
    const error = refused('That code has expired. Ask for a new one.', 'CODE_EXPIRED');
    expect(codeOf(error)).toBe('CODE_EXPIRED');
    expect(messageOf(error)).toBe('That code has expired. Ask for a new one.');
  });

  it('never shows internal error text', () => {
    expect(messageOf(refused('db exploded', 'INTERNAL_SERVER_ERROR'))).toBe(
      'Something went wrong. Try again.',
    );
  });

  it('falls back for network failures and anything else', () => {
    expect(codeOf(new Error('offline'))).toBeUndefined();
    expect(messageOf(new Error('offline'))).toBe('Something went wrong. Try again.');
    expect(codeOf(undefined)).toBeUndefined();
    expect(codeOf(refused('no code'))).toBeUndefined();
  });

  it('ignores the Apollo Client 3 shape, so a stale cast cannot hide a broken read', () => {
    expect(codeOf({ graphQLErrors: [{ extensions: { code: 'CONFLICT' } }] })).toBeUndefined();
  });
});
