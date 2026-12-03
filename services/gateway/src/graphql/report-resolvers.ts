import { REPORT_LIMITS } from '@chronos/contracts/chat';
import { ReportCategory } from '@chronos/contracts/moderation';
import { GraphQLError } from 'graphql';
import { z } from 'zod';
import type { GatewayContext } from '../auth/context.js';
import { fromGrpc } from '../identity/errors.js';
import { toDate, type WireTimestamp } from '../identity/identity-client.js';
import type { RateLimiter } from '../limits/rate-limit.js';
import type { MatchingClient } from '../matching/matching-client.js';
import type { ModerationClient } from '../moderation/moderation-client.js';
import type { ResolverMap } from './not-available.js';

const SIGN_IN = () =>
  new GraphQLError('Sign in to continue.', { extensions: { code: 'UNAUTHENTICATED' } });
const INVALID = () =>
  new GraphQLError('Invalid input.', { extensions: { code: 'BAD_USER_INPUT' } });
const NOT_FOUND = () =>
  new GraphQLError('That match was not found.', { extensions: { code: 'NOT_FOUND' } });
const NO_KEY = () =>
  new GraphQLError('Not available yet.', { extensions: { code: 'NOT_AVAILABLE' } });

const CATEGORY = {
  SCAM: ReportCategory.REPORT_CATEGORY_SCAM,
  HARASSMENT: ReportCategory.REPORT_CATEGORY_HARASSMENT,
  OUTING_THREAT: ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
  FAKE: ReportCategory.REPORT_CATEGORY_FAKE,
  UNDERAGE: ReportCategory.REPORT_CATEGORY_UNDERAGE,
  OTHER: ReportCategory.REPORT_CATEGORY_OTHER,
} as const;

const MAX_B64 = Math.ceil(REPORT_LIMITS.maxEvidenceBytes / 3) * 4;
const input = z.object({
  input: z.object({
    id: z.uuid(),
    matchId: z.uuid(),
    category: z.enum(
      Object.keys(CATEGORY) as [keyof typeof CATEGORY, ...(keyof typeof CATEGORY)[]],
    ),
    evidence: z
      .object({
        keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        ciphertext: z
          .string()
          .max(MAX_B64)
          .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
      })
      .nullish(),
    block: z.boolean().default(false),
  }),
});

export interface ReportResolverDeps {
  moderation: ModerationClient;
  matching: MatchingClient;
  rateLimiter: RateLimiter;
  moderationKey: { keyId: string; publicKey: string } | undefined;
}

/**
 * Reports (M4.5, ADR-0031). The evidence arrives sealed and is passed on as bytes, never opened or
 * logged. Signing in is enough: reporting is never behind the selfie check.
 */
export function reportResolvers(deps: ReportResolverDeps): ResolverMap {
  const viewerOf = (ctx: unknown): string => {
    const { viewer } = ctx as GatewayContext;
    if (!viewer) throw SIGN_IN();
    return viewer.accountId;
  };
  return {
    Query: {
      moderationKey: (_parent, _args, ctx) => {
        viewerOf(ctx);
        if (!deps.moderationKey) throw NO_KEY();
        return deps.moderationKey;
      },
    },
    Mutation: {
      report: async (_parent, args, ctx) => {
        const reporter = viewerOf(ctx);
        const parsed = input.safeParse(args);
        if (!parsed.success) throw INVALID();
        const r = parsed.data.input;
        await deps.rateLimiter.checkReport(reporter);
        let evidence: { keyId: string; ciphertext: Buffer } | undefined;
        if (r.evidence) {
          // Sealed to a key moderators don't hold would be unreadable forever: refuse it.
          if (r.evidence.keyId !== deps.moderationKey?.keyId) throw INVALID();
          const bytes = Buffer.from(r.evidence.ciphertext, 'base64');
          if (bytes.length <= 32 || bytes.length > REPORT_LIMITS.maxEvidenceBytes) throw INVALID();
          evidence = { keyId: r.evidence.keyId, ciphertext: bytes };
        }
        let subject: string;
        try {
          // Active or ended: unmatching or blocking first doesn't escape a report (ADR-0031 i).
          const { otherAccountId } = await deps.matching.call<{ otherAccountId?: string }>(
            'getReportableMatch',
            { accountId: reporter, matchId: r.matchId },
          );
          if (!otherAccountId) throw NOT_FOUND();
          subject = otherAccountId;
        } catch (error) {
          if (error instanceof GraphQLError) throw error;
          throw fromGrpc(error, { notFound: NOT_FOUND });
        }
        let stored: { reportId: string; createdAt: Date | WireTimestamp };
        try {
          stored = await deps.moderation.call('submitReport', {
            reportId: r.id,
            reporterAccountId: reporter,
            subjectAccountId: subject,
            matchId: r.matchId,
            category: CATEGORY[r.category],
            ...(evidence ? { evidence } : {}),
          });
        } catch (error) {
          throw fromGrpc(error, { notFound: NOT_FOUND });
        }
        // After the report is safe, so a failed block never loses it.
        if (r.block) {
          try {
            await deps.matching.call('block', {
              blockerAccountId: reporter,
              blockedAccountId: subject,
            });
          } catch (error) {
            throw fromGrpc(error);
          }
        }
        return { id: stored.reportId, status: 'RECEIVED', createdAt: toDate(stored.createdAt) };
      },
    },
  };
}
