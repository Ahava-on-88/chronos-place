import { callersFromProto, callersOf } from '@chronos/service-kit';
import { describe, expect, it } from 'vitest';
import { SAFETY_ALLOW_LIST } from '../src/allow-list.js';
import { SAFETY_PROTO } from '../src/proto.js';

describe('safety allow-list', () => {
  it('names exactly the callers the contract names, for every method', () => {
    expect(Object.fromEntries(callersOf(SAFETY_ALLOW_LIST.methods))).toEqual(
      Object.fromEntries(callersFromProto(SAFETY_PROTO, 'SafetyService')),
    );
  });
});
