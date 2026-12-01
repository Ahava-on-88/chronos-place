/**
 * Keeps the inbox current (ADR-0029 g, approved M4.3 plan): sync when the chat socket says
 * messages are waiting, every 30 seconds in case the socket is down, and when the tab comes back.
 * The socket only ever says "something is waiting"; what arrived is learned by fetching.
 */
export const POLL_MS = 30_000;

export interface WaitingSignal {
  /** Calls `onWaiting` on every nudge; returns the function that stops listening. */
  subscribe(onWaiting: () => void): () => void;
}

export function startSyncLoop(options: {
  sync: () => Promise<unknown>;
  signal?: WaitingSignal;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  visibility?: {
    addEventListener: Document['addEventListener'];
    removeEventListener: Document['removeEventListener'];
    readonly visibilityState: DocumentVisibilityState;
  };
}): () => void {
  let running = false;
  let again = false;
  const run = () => {
    // One sync at a time; a nudge during a sync means one more afterwards.
    if (running) {
      again = true;
      return;
    }
    running = true;
    void options
      .sync()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          run();
        }
      });
  };
  const every = options.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const stopEvery =
    options.clearInterval ??
    ((h) => {
      globalThis.clearInterval(h as number);
    });
  const timer = every(run, POLL_MS);
  const stopSignal = options.signal?.subscribe(run);
  const visibility = options.visibility;
  const onVisible = () => {
    if (visibility?.visibilityState === 'visible') run();
  };
  visibility?.addEventListener('visibilitychange', onVisible);
  run();
  return () => {
    stopEvery(timer);
    stopSignal?.();
    visibility?.removeEventListener('visibilitychange', onVisible);
  };
}
