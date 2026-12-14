'use client';

/**
 * Blocked members (TASKS M3.5, approved: first name only). Unblocking brings back no match or
 * likes; a member with no profile any more is left out.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { shortDate } from '@/lib/discovery';
import { messageOf } from '@/lib/graphql-errors';
import { ConfirmDialog } from './ConfirmDialog';
import { BLOCKED_COPY } from './discovery-copy';

const BLOCKED = gql(OPERATIONS.BlockedMembers.text);
const UNBLOCK = gql(OPERATIONS.Unblock.text);

interface Blocked {
  accountId: string;
  displayName: string | null;
  blockedAt: string;
}

const muted = { color: 'var(--color-text-muted)' };

export function BlockedMembers() {
  const { data, loading, error, refetch } = useQuery(
    BLOCKED as TypedDocumentNode<{ blockedMembers: Blocked[] }>,
    {
      fetchPolicy: 'network-only',
    },
  );
  const [pending, setPending] = useState<{ accountId: string; displayName: string } | null>(null);
  const [failure, setFailure] = useState<string | undefined>();
  const [unblock, unblocking] = useMutation(UNBLOCK);
  const blocked = (data?.blockedMembers ?? []).filter(
    (b): b is Blocked & { displayName: string } => b.displayName !== null,
  );

  return (
    <section aria-labelledby="blocked-heading" className="space-y-3">
      <h2 id="blocked-heading" className="text-lg font-semibold">
        {BLOCKED_COPY.heading}
      </h2>
      {loading && !data ? (
        <p role="status" style={muted}>
          Loading…
        </p>
      ) : error && !data ? (
        <p role="alert">{messageOf(error)}</p>
      ) : blocked.length === 0 ? (
        <p style={muted}>{BLOCKED_COPY.empty}</p>
      ) : (
        <ul className="space-y-2">
          {blocked.map((b) => (
            <li key={b.accountId} className="flex items-center justify-between gap-3">
              <span>
                {b.displayName}{' '}
                <span className="text-sm" style={muted}>
                  · <time dateTime={b.blockedAt}>{shortDate(b.blockedAt)}</time>
                </span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`${BLOCKED_COPY.unblock} ${b.displayName}`}
                onClick={() => {
                  setPending({ accountId: b.accountId, displayName: b.displayName });
                }}
              >
                {BLOCKED_COPY.unblock}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={pending !== null}
        message={pending ? BLOCKED_COPY.unblockConfirm(pending.displayName) : ''}
        confirmLabel={BLOCKED_COPY.unblock}
        busy={unblocking.loading}
        error={failure}
        onCancel={() => {
          setPending(null);
          setFailure(undefined);
        }}
        onConfirm={() => {
          if (!pending) return;
          void unblock({ variables: { accountId: pending.accountId } })
            .then(async () => {
              setPending(null);
              await refetch();
            })
            .catch((e: unknown) => {
              setFailure(messageOf(e));
            });
        }}
      />
    </section>
  );
}
