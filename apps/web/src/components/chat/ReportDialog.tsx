'use client';

/**
 * Report a match from the chat (M4.5, ADR-0031), in the approved words. The messages chosen and
 * the note are sealed on this device to the moderation key before anything is sent: our servers
 * never see them. "Also block" is ticked by default (approved).
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useApolloClient } from '@apollo/client/react';
import { REPORT_LIMITS } from '@chronos/contracts/chat';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import type { ChatEngine, ChatItem } from '@/lib/chat/engine';
import { buildEvidence, MAX_NOTE_LENGTH, sealEvidence } from '@/lib/chat/report';
import { messageOf } from '@/lib/graphql-errors';
import { CHAT_COPY } from './chat-copy';

const MODERATION_KEY: TypedDocumentNode<{
  moderationKey: { keyId: string; publicKey: string };
}> = gql(OPERATIONS.ModerationKey.text);
const REPORT = gql(OPERATIONS.Report.text);
type Category = keyof typeof CHAT_COPY.categories;

export function ReportDialog(props: {
  matchId: string;
  name: string;
  engine: ChatEngine;
  items: readonly ChatItem[];
  onClose: () => void;
  onDone: (blocked: boolean) => void;
}) {
  const client = useApolloClient();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const noteId = useId();
  const [category, setCategory] = useState<Category | undefined>();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState('');
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const messages = props.items.filter((i) => i.kind === 'message').slice(-50);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const toggle = (id: string) => {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < REPORT_LIMITS.maxMessages) next.add(id);
      return next;
    });
  };

  const send = async () => {
    if (!category) return;
    setBusy(true);
    setError(undefined);
    try {
      const id = crypto.randomUUID();
      const evidence = buildEvidence(
        messages.filter((m) => chosen.has(m.id)),
        note,
      );
      let sealed: { keyId: string; ciphertext: string } | null = null;
      if (evidence) {
        const { data } = await client.query({
          query: MODERATION_KEY,
          fetchPolicy: 'network-only',
        });
        if (!data) throw new Error('no data');
        sealed = sealEvidence(props.engine.crypto, data.moderationKey, evidence, id);
      }
      await client.mutate({
        mutation: REPORT,
        variables: { input: { id, matchId: props.matchId, category, evidence: sealed, block } },
      });
      props.onDone(block);
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
      className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl p-6 backdrop:bg-black/50"
      style={{ backgroundColor: 'var(--color-bg)', color: 'var(--color-text)' }}
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {CHAT_COPY.reportTitle(props.name)}
      </h2>
      <fieldset className="mt-4 space-y-1">
        <legend className="font-medium">{CHAT_COPY.reportWhat}</legend>
        {(Object.entries(CHAT_COPY.categories) as [Category, string][]).map(([value, label]) => (
          <label key={value} className="touch-target flex items-center gap-2">
            <input
              type="radio"
              name={`${titleId}-category`}
              value={value}
              checked={category === value}
              onChange={() => {
                setCategory(value);
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {messages.length > 0 ? (
        <fieldset className="mt-4 space-y-1">
          <legend className="text-sm">{CHAT_COPY.reportMessages}</legend>
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {messages.map((m) => (
              <li key={m.id}>
                <label className="touch-target flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={chosen.has(m.id)}
                    disabled={!chosen.has(m.id) && chosen.size >= REPORT_LIMITS.maxMessages}
                    onChange={() => {
                      toggle(m.id);
                    }}
                  />
                  <span className="break-words">{m.body}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}
      <label htmlFor={noteId} className="mt-4 block text-sm">
        {CHAT_COPY.reportNote}
      </label>
      <textarea
        id={noteId}
        value={note}
        rows={3}
        maxLength={MAX_NOTE_LENGTH}
        className="mt-1 w-full rounded-xl border p-2"
        style={{ borderColor: 'var(--color-border)', backgroundColor: 'var(--color-bg)' }}
        onChange={(e) => {
          setNote(e.target.value);
        }}
      />
      <label className="touch-target mt-3 flex items-center gap-2">
        <input
          type="checkbox"
          checked={block}
          onChange={(e) => {
            setBlock(e.target.checked);
          }}
        />
        {CHAT_COPY.alsoBlock(props.name)}
      </label>
      {error ? (
        <p
          role="alert"
          className="mt-3 text-sm font-medium"
          style={{ color: 'var(--color-destructive)' }}
        >
          {error}
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={props.onClose}>
          {CHAT_COPY.cancel}
        </Button>
        <Button
          variant="destructive"
          isLoading={busy}
          disabled={!category}
          onClick={() => void send()}
        >
          {CHAT_COPY.sendReport}
        </Button>
      </div>
    </dialog>
  );
}
