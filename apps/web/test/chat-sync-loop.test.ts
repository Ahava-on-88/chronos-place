import { CombinedGraphQLErrors } from '@apollo/client';
import { describe, expect, it } from 'vitest';
import { chatError } from '../src/lib/chat/graphql-api';
import { ChatUnavailable, DeviceChanged } from '../src/lib/chat/api';
import { POLL_MS, startSyncLoop } from '../src/lib/chat/sync-loop';

function harness() {
  let tick: (() => void) | undefined;
  let nudge: (() => void) | undefined;
  let release: (() => void) | undefined;
  const calls: number[] = [];
  const stop = startSyncLoop({
    sync: () => {
      calls.push(calls.length);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    signal: {
      subscribe: (fn) => {
        nudge = fn;
        return () => {
          nudge = undefined;
        };
      },
    },
    setInterval: (fn, ms) => {
      expect(ms).toBe(POLL_MS);
      tick = fn;
      return 1;
    },
    clearInterval: () => {
      tick = undefined;
    },
  });
  const settle = async () => {
    release?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return {
    calls,
    stop,
    settle,
    nudge: () => nudge?.(),
    tick: () => tick?.(),
    stopped: () => !tick && !nudge,
  };
}

describe('the chat sync loop', () => {
  it('syncs at once, then on nudges and every 30 seconds', async () => {
    const h = harness();
    expect(h.calls).toHaveLength(1);
    await h.settle();
    h.nudge();
    await h.settle();
    h.tick();
    await h.settle();
    expect(h.calls).toHaveLength(3);
  });

  it('runs one sync at a time, and one more for nudges that came during it', async () => {
    const h = harness();
    h.nudge();
    h.nudge();
    h.tick();
    expect(h.calls).toHaveLength(1);
    await h.settle();
    expect(h.calls).toHaveLength(2);
    await h.settle();
    expect(h.calls).toHaveLength(2);
  });

  it('stops listening and polling when stopped', async () => {
    const h = harness();
    await h.settle();
    h.stop();
    expect(h.stopped()).toBe(true);
  });
});

describe('chat errors from the gateway', () => {
  const graphql = (code: string) =>
    new CombinedGraphQLErrors({ errors: [{ message: 'refused', extensions: { code } }] });
  it('maps the codes the engine acts on', () => {
    expect(chatError(graphql('CHAT_DEVICE_CHANGED'))).toBeInstanceOf(DeviceChanged);
    expect(chatError(graphql('NOT_FOUND'))).toBeInstanceOf(ChatUnavailable);
    const other = graphql('RATE_LIMITED');
    expect(chatError(other)).toBe(other);
  });
});
