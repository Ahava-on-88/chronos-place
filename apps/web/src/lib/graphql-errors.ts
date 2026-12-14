import { CombinedGraphQLErrors } from '@apollo/client';

/**
 * The first GraphQL error the gateway returned, if the failure was one. Apollo Client 4 reports
 * them as CombinedGraphQLErrors (`errors`); the 3.x `graphQLErrors` property no longer exists.
 */
function firstGraphQLError(error: unknown) {
  return CombinedGraphQLErrors.is(error) ? error.errors[0] : undefined;
}

/** The gateway's error code (e.g. CONFLICT, CHAT_DEVICE_CHANGED), if there is one. */
export function codeOf(error: unknown): string | undefined {
  const code = firstGraphQLError(error)?.extensions?.['code'];
  return typeof code === 'string' ? code : undefined;
}

/** The gateway's messages are written for members; anything else gets a plain fallback. */
export function messageOf(error: unknown): string {
  const first = firstGraphQLError(error);
  if (first && codeOf(error) !== 'INTERNAL_SERVER_ERROR') return first.message;
  return 'Something went wrong. Try again.';
}
