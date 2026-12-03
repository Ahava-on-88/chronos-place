import { callersFromProto, callersOf } from '@chronos/service-kit';
import { describe, expect, it } from 'vitest';
import { MODERATION_ALLOW_LIST } from '../src/allow-list.js';
import { MODERATION_PROTO } from '../src/proto.js';

describe('moderation allow-list', () => {
  it('names exactly the callers the contract names, for every method', () => {
    expect(Object.fromEntries(callersOf(MODERATION_ALLOW_LIST.methods))).toEqual(
      Object.fromEntries(callersFromProto(MODERATION_PROTO, 'ModerationService')),
    );
  });
});
