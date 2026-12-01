import { createClient } from 'graphql-ws';
import { OPERATIONS } from '@/graphql/operations.generated';
import type { WaitingSignal } from './sync-loop';

/** The gateway's chat socket behind the web app's same-origin rewrite (next.config.ts). */
export const CHAT_SOCKET_PATH = '/api/graphql/ws';

/**
 * "Messages are waiting" over the gateway's WebSocket (ADR-0029 g). The socket authenticates with
 * the session cookie; when the access token expires the gateway closes it, and it reconnects once
 * the app has refreshed the session (any HTTP request does). Only the approved subscription is
 * sent, by hash.
 */
export function socketSignal(
  location: Pick<Location, 'protocol' | 'host'> = window.location,
): WaitingSignal {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${CHAT_SOCKET_PATH}`;
  return {
    subscribe(onWaiting) {
      const client = createClient({
        url,
        lazy: true,
        retryAttempts: Number.POSITIVE_INFINITY,
        shouldRetry: () => true,
        // 1 s, 2 s, 4 s… up to 30 s, with jitter, so a restart doesn't bring every app back at once.
        retryWait: (retries) =>
          new Promise((resolve) =>
            setTimeout(resolve, Math.min(30_000, 1_000 * 2 ** retries) * (0.5 + Math.random() / 2)),
          ),
      });
      const stop = client.subscribe(
        {
          query: OPERATIONS.ChatWaiting.text,
          extensions: { persistedQuery: { version: 1, sha256Hash: OPERATIONS.ChatWaiting.hash } },
        },
        { next: onWaiting, error: () => undefined, complete: () => undefined },
      );
      return () => {
        stop();
        void client.dispose();
      };
    },
  };
}
