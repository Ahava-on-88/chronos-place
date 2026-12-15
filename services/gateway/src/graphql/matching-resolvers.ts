import { GraphQLError } from 'graphql';
import { z } from 'zod';
import type { GatewayContext } from '../auth/context.js';
import { fromGrpc } from '../identity/errors.js';
import { toDate, type WireTimestamp } from '../identity/identity-client.js';
import type { MatchingClient } from '../matching/matching-client.js';
import type { Plans } from '../plans/plans.js';
import type { ProfileClient } from '../profile/profile-client.js';
import type { ResolverMap } from './not-available.js';
import { profileLookup } from './public-profile.js';

/** The most matches one page returns: as many as one profile lookup can name. */
export const MATCHES_PAGE_MAX = 50;

const SIGN_IN = () =>
  new GraphQLError('Sign in to continue.', { extensions: { code: 'UNAUTHENTICATED' } });
const INVALID = () =>
  new GraphQLError('Invalid input.', { extensions: { code: 'BAD_USER_INPUT' } });
const MATCH_NOT_FOUND = () =>
  new GraphQLError('That match was not found.', { extensions: { code: 'NOT_FOUND' } });

const inputs = {
  page: z.object({
    first: z.number().int().min(1).max(MATCHES_PAGE_MAX).nullish(),
    after: z.string().max(200).nullish(),
  }),
  /** Past matches: up to 100 a page, 50 by default (schema). */
  pastPage: z.object({
    first: z.number().int().min(1).max(100).nullish(),
    after: z.string().max(200).nullish(),
  }),
  account: z.object({ accountId: z.uuid() }),
  match: z.object({ matchId: z.uuid() }),
};

interface WireMatch {
  matchId: string;
  otherAccountId: string;
  createdAt: Date | WireTimestamp;
  cursor: string;
}

export interface MatchingResolverDeps {
  matching: MatchingClient;
  profile: ProfileClient;
  plans: Pick<Plans, 'countLike'>;
}

/**
 * Likes, passes, matches and blocks (TASKS M3.1), served by the matching service. Another member's
 * profile only ever comes from the profile service, which leaves out anyone blocked either way.
 * Nothing here says whether someone blocked the member: liking someone you cannot see answers like
 * a like that did not match, and block and unblock always succeed.
 */
export function matchingResolvers(deps: MatchingResolverDeps): ResolverMap {
  const call = async <T>(method: string, request: object): Promise<T> => {
    try {
      return await deps.matching.call<T>(method, request);
    } catch (error) {
      throw fromGrpc(error, { notFound: MATCH_NOT_FOUND });
    }
  };
  const profilesFor = profileLookup(deps.profile);

  const viewerOf = (ctx: unknown): string => {
    const { viewer } = ctx as GatewayContext;
    if (!viewer) throw SIGN_IN();
    return viewer.accountId;
  };
  const parse = <T extends z.ZodType>(schema: T, value: unknown): z.output<T> => {
    const result = schema.safeParse(value);
    if (!result.success) throw INVALID();
    return result.data;
  };
  /** Another member's id: acting on yourself is invalid input. */
  const other = (args: unknown, self: string): string => {
    const { accountId } = parse(inputs.account, args);
    if (accountId === self) throw INVALID();
    return accountId;
  };

  return {
    Query: {
      matches: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { first, after } = parse(inputs.page, args);
        const { matches = [], nextPageToken } = await call<{
          matches?: WireMatch[];
          nextPageToken: string;
        }>('listMatches', {
          accountId,
          pageSize: first ?? MATCHES_PAGE_MAX,
          pageToken: after ?? '',
        });
        const profiles = await profilesFor(
          accountId,
          matches.map((m) => m.otherAccountId),
        );
        return {
          // A match whose profile is paused, private or gone is left out of the list.
          edges: matches.flatMap((m) => {
            const profile = profiles.get(m.otherAccountId);
            return profile
              ? [
                  {
                    cursor: m.cursor,
                    node: { id: m.matchId, profile, matchedAt: toDate(m.createdAt) },
                  },
                ]
              : [];
          }),
          pageInfo: {
            endCursor: matches.at(-1)?.cursor ?? null,
            hasNextPage: nextPageToken !== '',
          },
        };
      },

      /**
       * Ended matches with first names (ADR-0031 i, approved 2026-12-03), so the member can still
       * report. Profile asks matching which matches those are; the gateway only says who is asking.
       */
      pastMatches: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { first, after } = parse(inputs.pastPage, args);
        const { pastMatches = [], nextPageToken } = await deps.profile
          .call<{
            pastMatches?: { matchId: string; displayName: string; cursor: string }[];
            nextPageToken: string;
          }>('listPastMatchNames', {
            accountId,
            pageSize: first ?? MATCHES_PAGE_MAX,
            pageToken: after ?? '',
          })
          .catch((error: unknown) => {
            throw fromGrpc(error);
          });
        return {
          edges: pastMatches.map((p) => ({
            cursor: p.cursor,
            node: { id: p.matchId, displayName: p.displayName === '' ? null : p.displayName },
          })),
          pageInfo: {
            endCursor: pastMatches.at(-1)?.cursor ?? null,
            hasNextPage: nextPageToken !== '',
          },
        };
      },

      blockedMembers: async (_parent, _args, ctx) => {
        const accountId = viewerOf(ctx);
        // First names come from profile, which asks matching itself who was blocked (M3.5).
        const [{ blocked = [] }, { names = [] }] = await Promise.all([
          call<{ blocked?: { accountId: string; blockedAt: Date | WireTimestamp }[] }>(
            'listBlocked',
            { accountId },
          ),
          deps.profile
            .call<{ names?: { accountId: string; displayName: string }[] }>(
              'getBlockedMemberNames',
              { blockerAccountId: accountId },
            )
            .catch((error: unknown) => {
              throw fromGrpc(error);
            }),
        ]);
        const byId = new Map(names.map((n) => [n.accountId, n.displayName]));
        return blocked.map((b) => ({
          accountId: b.accountId,
          displayName: byId.get(b.accountId) ?? null,
          blockedAt: toDate(b.blockedAt),
        }));
      },
    },

    Mutation: {
      like: async (_parent, args, ctx) => {
        const fromAccountId = viewerOf(ctx);
        const toAccountId = other(args, fromAccountId);
        const none = { matched: false, match: null };
        // Only someone the member can see: a blocked, paused or unknown member answers as no match.
        const profile = (await profilesFor(fromAccountId, [toAccountId])).get(toAccountId);
        if (!profile) return none;
        // Free members have a daily limit (M6.3). Blocks, passes and unmatching never do.
        await deps.plans.countLike(fromAccountId);
        const result = await call<{ matched: boolean; matchId: string }>('like', {
          fromAccountId,
          toAccountId,
        });
        if (!result.matched) return none;
        const { match } = await call<{ match?: WireMatch }>('getMatch', {
          accountId: fromAccountId,
          matchId: result.matchId,
        });
        return {
          matched: true,
          match: match ? { id: match.matchId, profile, matchedAt: toDate(match.createdAt) } : null,
        };
      },

      pass: async (_parent, args, ctx) => {
        const fromAccountId = viewerOf(ctx);
        await call('pass', { fromAccountId, toAccountId: other(args, fromAccountId) });
        return true;
      },

      unmatch: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { matchId } = parse(inputs.match, args);
        await call('unmatch', { accountId, matchId });
        return true;
      },

      block: async (_parent, args, ctx) => {
        const blockerAccountId = viewerOf(ctx);
        await call('block', { blockerAccountId, blockedAccountId: other(args, blockerAccountId) });
        return true;
      },

      unblock: async (_parent, args, ctx) => {
        const blockerAccountId = viewerOf(ctx);
        await call('unblock', {
          blockerAccountId,
          blockedAccountId: other(args, blockerAccountId),
        });
        return true;
      },
    },
  };
}
