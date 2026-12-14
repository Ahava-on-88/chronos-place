'use client';

/** The member's matches (TASKS M3.5): photo, name, when, and Unmatch or Block, each confirmed. */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import Link from 'next/link';
import { useState } from 'react';
import { CHAT_COPY } from '@/components/chat/chat-copy';
import { PastMatches } from '@/components/chat/PastMatches';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { shortDate } from '@/lib/discovery';
import { messageOf } from '@/lib/graphql-errors';
import { ConfirmDialog } from './ConfirmDialog';
import { MATCHES_COPY } from './discovery-copy';

const MATCHES = gql(OPERATIONS.Matches.text);
const UNMATCH = gql(OPERATIONS.Unmatch.text);
const BLOCK = gql(OPERATIONS.Block.text);

interface MatchNode {
  id: string;
  matchedAt: string;
  profile: { id: string; displayName: string; age: number; photos: { id: string; url: string }[] };
}
type Pending = { kind: 'unmatch' | 'block'; match: MatchNode } | null;

const muted = { color: 'var(--color-text-muted)' };

export function Matches() {
  const { data, loading, error, refetch } = useQuery(
    MATCHES as TypedDocumentNode<{
      matches: { edges: { node: MatchNode }[] };
    }>,
    { fetchPolicy: 'network-only', variables: { first: 50 } },
  );
  const [pending, setPending] = useState<Pending>(null);
  const [failure, setFailure] = useState<string | undefined>();
  const [unmatch, unmatching] = useMutation(UNMATCH);
  const [block, blocking] = useMutation(BLOCK);

  if (loading && !data)
    return (
      <p role="status" style={muted}>
        Loading…
      </p>
    );
  if (error && !data) return <p role="alert">{messageOf(error)}</p>;
  const matches = data?.matches.edges.map((e) => e.node) ?? [];

  const confirm = async () => {
    if (!pending) return;
    setFailure(undefined);
    try {
      if (pending.kind === 'unmatch') await unmatch({ variables: { matchId: pending.match.id } });
      else await block({ variables: { accountId: pending.match.profile.id } });
      setPending(null);
      await refetch();
    } catch (e) {
      setFailure(messageOf(e));
    }
  };

  return (
    <>
      {matches.length === 0 ? (
        <p style={muted}>{MATCHES_COPY.empty}</p>
      ) : (
        <ul className="space-y-3">
          {matches.map((m) => {
            const photo = m.profile.photos[0];
            return (
              <li
                key={m.id}
                className="flex items-center gap-3 rounded-xl border p-3"
                style={{ borderColor: 'var(--color-border)' }}
              >
                {photo ? (
                  <img
                    src={photo.url}
                    alt=""
                    width={56}
                    height={56}
                    className="h-14 w-14 rounded-full object-cover"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="h-14 w-14 rounded-full"
                    style={{ backgroundColor: 'var(--color-bg-muted)' }}
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {m.profile.displayName}, <span style={muted}>{m.profile.age}</span>
                  </p>
                  <p className="text-sm" style={muted}>
                    Matched <time dateTime={m.matchedAt}>{shortDate(m.matchedAt)}</time>
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  <Link
                    href={`/chat/${m.id}`}
                    aria-label={`${CHAT_COPY.message} ${m.profile.displayName}`}
                    className="touch-target inline-flex items-center justify-center rounded-lg px-3 text-sm font-semibold"
                    style={{
                      backgroundColor: 'var(--color-primary)',
                      color: 'var(--color-text-on-brand)',
                    }}
                  >
                    {CHAT_COPY.message}
                  </Link>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`${MATCHES_COPY.unmatch} ${m.profile.displayName}`}
                    onClick={() => {
                      setPending({ kind: 'unmatch', match: m });
                    }}
                  >
                    {MATCHES_COPY.unmatch}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`${MATCHES_COPY.block} ${m.profile.displayName}`}
                    onClick={() => {
                      setPending({ kind: 'block', match: m });
                    }}
                  >
                    {MATCHES_COPY.block}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={pending !== null}
        message={
          pending === null
            ? ''
            : pending.kind === 'unmatch'
              ? MATCHES_COPY.unmatchConfirm(pending.match.profile.displayName)
              : MATCHES_COPY.blockConfirm(pending.match.profile.displayName)
        }
        confirmLabel={pending?.kind === 'block' ? MATCHES_COPY.block : MATCHES_COPY.unmatch}
        busy={unmatching.loading || blocking.loading}
        error={failure}
        onCancel={() => {
          setPending(null);
          setFailure(undefined);
        }}
        onConfirm={() => {
          void confirm();
        }}
      />
      <PastMatches />
    </>
  );
}
