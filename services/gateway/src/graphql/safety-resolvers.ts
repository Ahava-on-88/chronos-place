import { status } from '@grpc/grpc-js';
import { GraphQLError } from 'graphql';
import { z } from 'zod';
import type { GatewayContext } from '../auth/context.js';
import { fromGrpc } from '../identity/errors.js';
import { toDate, type WireTimestamp } from '../identity/identity-client.js';
import type { SafetyClient } from '../safety/safety-client.js';
import type { ResolverMap } from './not-available.js';

const SIGN_IN = () =>
  new GraphQLError('Sign in to continue.', { extensions: { code: 'UNAUTHENTICATED' } });
const INVALID = () =>
  new GraphQLError('Invalid input.', { extensions: { code: 'BAD_USER_INPUT' } });
const LINK_NOT_FOUND = () =>
  new GraphQLError('This link has expired or was already used.', {
    extensions: { code: 'NOT_FOUND' },
  });
const ALREADY_OPEN = () =>
  new GraphQLError('A check-in is already open.', { extensions: { code: 'CONFLICT' } });

/** Names are checked again by the safety service; this only stops oversized input early. */
const name = z.string().trim().min(1).max(60);
const contactInput = z.object({
  input: z.object({ name, email: z.string().trim().min(3).max(254), yourName: name }),
});
const confirmInput = z.object({ linkCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const checkInInput = z.object({
  input: z.object({
    dueAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
    plans: z.string().max(500).nullish(),
    sharePlansNow: z.boolean().nullish(),
  }),
});

interface WireContact {
  name: string;
  emailHint: string;
  confirmedAt?: Date | WireTimestamp | null;
}
interface WireCheckIn {
  id: string;
  dueAt: Date | WireTimestamp;
  details?: string;
  alertedAt?: Date | WireTimestamp | null;
}

const contactOut = (c: WireContact) => ({
  name: c.name,
  emailHint: c.emailHint,
  confirmed: Boolean(c.confirmedAt),
  confirmedAt: c.confirmedAt ? toDate(c.confirmedAt) : null,
});
const checkInOut = (c: WireCheckIn) => ({
  id: c.id,
  dueAt: toDate(c.dueAt),
  plans: c.details ? c.details : null,
  alertedAt: c.alertedAt ? toDate(c.alertedAt) : null,
});

export interface SafetyResolverDeps {
  safety: SafetyClient;
}

/**
 * Date safety (M5.7, ADR-0034). Signing in is enough: safety is never behind the selfie check or a
 * plan. The contact's address, names and plans pass through to the safety service and back to the
 * member only; they're never logged here.
 */
export function safetyResolvers(deps: SafetyResolverDeps): ResolverMap {
  const viewerOf = (ctx: unknown): string => {
    const { viewer } = ctx as GatewayContext;
    if (!viewer) throw SIGN_IN();
    return viewer.accountId;
  };
  const call = async <T>(method: string, request: object): Promise<T> => {
    try {
      return await deps.safety.call<T>(method, request);
    } catch (error) {
      if ((error as { code?: unknown }).code === status.ALREADY_EXISTS) throw ALREADY_OPEN();
      throw fromGrpc(error, { notFound: LINK_NOT_FOUND });
    }
  };
  return {
    Query: {
      dateSafety: async (_parent, _args, ctx) => {
        const accountId = viewerOf(ctx);
        const r = await call<{ contact?: WireContact | null; checkIn?: WireCheckIn | null }>(
          'getSafety',
          { accountId },
        );
        return {
          trustedContact: r.contact ? contactOut(r.contact) : null,
          checkIn: r.checkIn ? checkInOut(r.checkIn) : null,
        };
      },
    },
    Mutation: {
      setTrustedContact: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const parsed = contactInput.safeParse(args);
        if (!parsed.success) throw INVALID();
        const { input } = parsed.data;
        const r = await call<{ contact: WireContact }>('setTrustedContact', {
          accountId,
          contactName: input.name,
          contactEmail: input.email,
          memberName: input.yourName,
        });
        return contactOut(r.contact);
      },
      removeTrustedContact: async (_parent, _args, ctx) => {
        await call('removeTrustedContact', { accountId: viewerOf(ctx) });
        return true;
      },
      confirmTrustedContact: async (_parent, args) => {
        const parsed = confirmInput.safeParse(args);
        if (!parsed.success) throw LINK_NOT_FOUND();
        const r = await call<{ memberName: string }>('confirmTrustedContact', {
          token: parsed.data.linkCode,
        });
        return { memberName: r.memberName };
      },
      startCheckIn: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const parsed = checkInInput.safeParse(args);
        if (!parsed.success) throw INVALID();
        const { input } = parsed.data;
        const r = await call<{ checkIn: WireCheckIn }>('startCheckIn', {
          accountId,
          // The contracts' Timestamp wrapper turns a Date into seconds and nanos on the wire.
          dueAt: input.dueAt,
          details: input.plans ?? '',
          shareNow: input.sharePlansNow ?? false,
        });
        return checkInOut(r.checkIn);
      },
      checkInSafe: async (_parent, _args, ctx) => {
        await call('checkInSafe', { accountId: viewerOf(ctx) });
        return true;
      },
      cancelCheckIn: async (_parent, _args, ctx) => {
        await call('cancelCheckIn', { accountId: viewerOf(ctx) });
        return true;
      },
    },
  };
}
