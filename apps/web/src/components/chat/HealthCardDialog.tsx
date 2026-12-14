'use client';

/**
 * A match's health card, read through the Disclosure Service (M4.4): every read is audited there,
 * nothing is cached, and the dialog closes when the share's lease runs out. Null means "not
 * permitted, for any reason", shown as one plain sentence.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useQuery } from '@apollo/client/react';
import type { ConditionStatus, GrantScope } from '@chronos/contracts/graphql/types';
import { useEffect, useId, useRef } from 'react';
import { STATUS_LABELS } from '@/components/health/health-copy';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { CHAT_COPY } from './chat-copy';

const HEALTH_CARD: TypedDocumentNode<Card> = gql(OPERATIONS.HealthCard.text);
const MAX_TIMER_MS = 2 ** 31 - 1;

interface Card {
  healthProfileOf: {
    conditions: { code: string; status: ConditionStatus }[];
    freeText: string | null;
    note: string | null;
    scope: GrantScope;
    leaseExpiresAt: string;
  } | null;
  conditionTaxonomy: { code: string; label: string }[];
}

export function HealthCardDialog({
  accountId,
  onClose,
}: {
  accountId: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const { data, loading, error } = useQuery(HEALTH_CARD, {
    variables: { accountId },
    fetchPolicy: 'no-cache',
  });
  const card = data?.healthProfileOf ?? null;

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  // The share's lease: once it runs out, the card goes from the screen too.
  useEffect(() => {
    if (!card) return;
    const ms = new Date(card.leaseExpiresAt).getTime() - Date.now();
    // setTimeout overflows past about 24.8 days and would fire at once; a dialog is never open that long.
    const timer = setTimeout(onClose, Math.min(MAX_TIMER_MS, Math.max(0, ms)));
    return () => {
      clearTimeout(timer);
    };
  }, [card, onClose]);

  const labels = new Map((data?.conditionTaxonomy ?? []).map((e) => [e.code, e.label]));
  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="max-w-sm rounded-2xl p-6 backdrop:bg-black/50"
      style={{ backgroundColor: 'var(--color-bg)', color: 'var(--color-text)' }}
    >
      <h2 id={headingId} className="text-lg font-semibold">
        {CHAT_COPY.viewCard}
      </h2>
      {loading ? (
        <p role="status">Loading…</p>
      ) : error || !card ? (
        <p className="mt-3">{CHAT_COPY.cardUnavailable}</p>
      ) : (
        <div className="mt-3 space-y-3">
          <ul className="space-y-1">
            {card.conditions.map((c) => (
              <li key={c.code}>
                {labels.get(c.code) ?? c.code}: {STATUS_LABELS[c.status]}
              </li>
            ))}
          </ul>
          {card.freeText ? <p className="whitespace-pre-wrap">{card.freeText}</p> : null}
          {card.note ? <p className="whitespace-pre-wrap">{card.note}</p> : null}
        </div>
      )}
      <div className="mt-6 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          {CHAT_COPY.close}
        </Button>
      </div>
    </dialog>
  );
}
