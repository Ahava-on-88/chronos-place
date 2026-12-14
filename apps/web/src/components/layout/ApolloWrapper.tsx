'use client';

/**
 * Apollo Client provider for Client Components.
 *
 * The browser only ever calls the same-origin /api/graphql path (rewritten to the gateway in
 * next.config.ts), so the session cookies stay first-party and the CSP keeps connect-src 'self'.
 * Every request names its approved operation by hash, and an expired access cookie is renewed
 * silently (ADR-0021).
 */
import { ApolloLink, HttpLink } from '@apollo/client';
import {
  ApolloClient,
  ApolloNextAppProvider,
  InMemoryCache,
} from '@apollo/client-integration-nextjs';
import { persistedOperationLink, sessionRefreshLink } from '@/lib/apollo-links';
import { refreshSession as refresh } from '@/lib/session';
import { GRAPHQL_PATH } from '@/lib/session-refresh';

function makeClient() {
  return new ApolloClient({
    // The approved operations' text carries __typename on every object (scripts/operations-gen),
    // so the gateway's results match what the cache expects.
    cache: new InMemoryCache(),
    // Apollo Client 4 turned this on by default, so a refetch sets `loading` again. Screens that
    // show "Loading…" while loading would then unmount their forms on every save and lose the
    // "Saved." status and any error. Keep Apollo 3's behaviour: `loading` covers the first load.
    defaultOptions: { watchQuery: { notifyOnNetworkStatusChange: false } },
    link: ApolloLink.from([
      sessionRefreshLink(refresh, () => {
        window.location.assign('/sign-in');
      }),
      persistedOperationLink,
      new HttpLink({
        uri: GRAPHQL_PATH,
        credentials: 'same-origin',
        fetchOptions: { cache: 'no-store' },
      }),
    ]),
  });
}

/**
 * `nonce` is this request's CSP nonce (ADR-0017): the scripts that carry server-rendered query
 * state to the browser are inline, so they need it to run.
 */
export function ApolloWrapper({
  children,
  nonce,
}: {
  children: React.ReactNode;
  nonce?: string | undefined;
}) {
  return (
    <ApolloNextAppProvider makeClient={makeClient} extraScriptProps={nonce ? { nonce } : {}}>
      {children}
    </ApolloNextAppProvider>
  );
}
