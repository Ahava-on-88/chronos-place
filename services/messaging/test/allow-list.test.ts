import { callersFromProto, callersOf } from '@chronos/service-kit';
import { describe, expect, it } from 'vitest';
import { MESSAGING_ALLOW_LIST } from '../src/allow-list.js';
import { MESSAGING_PROTO } from '../src/proto.js';

describe('messaging allow-list', () => {
  it('names exactly the callers the contract names, for every method', () => {
    expect(Object.fromEntries(callersOf(MESSAGING_ALLOW_LIST.methods))).toEqual(
      Object.fromEntries(callersFromProto(MESSAGING_PROTO, 'MessagingService')),
    );
  });
});
