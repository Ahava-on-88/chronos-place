import { callersFromProto, callersOf } from '@chronos/service-kit';
import { describe, expect, it } from 'vitest';
import { PAYMENTS_ALLOW_LIST } from '../src/allow-list.js';
import { PAYMENTS_PROTO } from '../src/proto.js';

describe('payments allow-list', () => {
  it('names exactly the callers the contract names, for every method', () => {
    expect(Object.fromEntries(callersOf(PAYMENTS_ALLOW_LIST.methods))).toEqual(
      Object.fromEntries(callersFromProto(PAYMENTS_PROTO, 'PaymentsService')),
    );
  });
});
