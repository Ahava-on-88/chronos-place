'use client';

/**
 * Matches that have ended (ADR-0031 i, approved 2026-12-03), so a member can still report someone
 * who unmatched or blocked them. First names only: no photo, and never who ended it or why. Report
 * opens the old chat, read-only, where the history on this device can be chosen as evidence.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useQuery } from '@apollo/client/react';
import Link from 'next/link';
import { useId } from 'react';
import { OPERATIONS } from '@/graphql/operations.generated';
import { CHAT_COPY } from './chat-copy';

const PAST: TypedDocumentNode<{ pastMatches: { edges: { node: PastMatchNode }[] } }> = gql(
  OPERATIONS.PastMatches.text,
);
const muted = { color: 'var(--color-text-muted)' };

export interface PastMatchNode {
  id: string;
  displayName: string | null;
}

export function PastMatches() {
  const heading = useId();
  const { data } = useQuery(PAST, {
    fetchPolicy: 'network-only',
    variables: { first: 50 },
  });
  // A member whose profile is already gone (erasure in progress) has no name to show.
  const past = (data?.pastMatches.edges ?? []).flatMap((e) =>
    e.node.displayName ? [{ id: e.node.id, name: e.node.displayName }] : [],
  );
  if (past.length === 0) return null;
  return (
    <section aria-labelledby={heading} className="space-y-3 pt-4">
      <h2 id={heading} className="text-lg font-semibold">
        {CHAT_COPY.pastMatches}
      </h2>
      <ul className="space-y-3">
        {past.map((p) => (
          <li
            key={p.id}
            className="flex items-center gap-3 rounded-xl border p-3"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{p.name}</p>
              <p className="text-sm" style={muted}>
                {CHAT_COPY.matchEnded}
              </p>
            </div>
            <Link
              href={`/chat/${p.id}`}
              aria-label={`${CHAT_COPY.report} ${p.name}`}
              className="touch-target inline-flex items-center justify-center rounded-lg border px-3 text-sm font-semibold"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              {CHAT_COPY.report}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
