'use client';

/**
 * One chat with a match (M4.3). Messages are decrypted on this device only; the list is a live
 * region so screen readers hear new messages, and every control has a visible label.
 */
import { gql, useQuery } from '@apollo/client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { ChatUnavailable } from '@/lib/chat/api';
import type { ChatItem } from '@/lib/chat/engine';
import { MAX_TEXT_LENGTH } from '@/lib/chat/message';
import { CHAT_COPY } from './chat-copy';
import { useChat } from './ChatProvider';

const MATCHES = gql(OPERATIONS.Matches.text);
const muted = { color: 'var(--color-text-muted)' };

const time = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Johannesburg',
  }).format(new Date(iso));

export function ChatThread({ matchId }: { matchId: string }) {
  const { state, engine, version, setViewing } = useChat();
  const { data, loading } = useQuery<{
    matches: { edges: { node: { id: string; profile: { displayName: string } } }[] };
  }>(MATCHES, { fetchPolicy: 'network-only', variables: { first: 50 } });
  const match = data?.matches.edges.find((e) => e.node.id === matchId)?.node;
  const name = match?.profile.displayName ?? '';
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [gone, setGone] = useState(false);
  const inputId = useId();
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    setViewing(matchId);
    return () => {
      setViewing(undefined);
    };
  }, [matchId, setViewing]);

  const reload = useCallback(async () => {
    if (engine) setItems(await engine.history(matchId));
  }, [engine, matchId]);

  useEffect(() => {
    void reload();
  }, [reload, version]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length]);

  if (loading && !data)
    return (
      <p role="status" style={muted}>
        Loading…
      </p>
    );
  if (!match || gone) return <p role="alert">{CHAT_COPY.gone}</p>;
  if (state === 'verify') return <p role="alert">{CHAT_COPY.verifyFirst}</p>;
  if (state === 'unavailable') return <p role="alert">{CHAT_COPY.unavailable}</p>;

  const fail = (error: unknown) => {
    if (error instanceof ChatUnavailable) setGone(true);
    else setProblem(CHAT_COPY.unavailable);
  };

  const send = async () => {
    if (!engine) return;
    const text = draft.trim();
    if (text.length === 0) return;
    if (text.length > MAX_TEXT_LENGTH) {
      setProblem(CHAT_COPY.tooLong);
      return;
    }
    setProblem(undefined);
    setDraft('');
    try {
      await engine.send(matchId, text);
    } catch (error) {
      fail(error);
    }
    await reload();
  };

  const retry = async (id: string) => {
    if (!engine) return;
    try {
      await engine.retry(matchId, id);
    } catch (error) {
      fail(error);
    }
    await reload();
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <h1 className="text-xl font-semibold">{CHAT_COPY.header(name)}</h1>
      <p className="text-sm" style={muted}>
        {CHAT_COPY.history}
      </p>
      {items.length === 0 && state === 'ready' ? (
        <p style={muted}>{CHAT_COPY.empty(name)}</p>
      ) : null}
      <div role="log" aria-live="polite" aria-label={CHAT_COPY.header(name)} className="flex-1">
        <ol className="space-y-2">
          {items.map((item) => (
            <li
              key={item.id}
              className={
                item.kind === 'message' && item.from === 'me'
                  ? 'flex justify-end'
                  : 'flex justify-start'
              }
            >
              {item.kind === 'message' ? (
                <div
                  className="max-w-[80%] rounded-2xl px-3 py-2"
                  style={{
                    backgroundColor:
                      item.from === 'me' ? 'var(--color-primary)' : 'var(--color-bg-muted)',
                    color: item.from === 'me' ? 'var(--color-text-on-brand)' : 'var(--color-text)',
                  }}
                >
                  <p className="whitespace-pre-wrap break-words">{item.body}</p>
                  <p className="mt-1 text-xs">
                    <time dateTime={item.sentAt}>{time(item.sentAt)}</time>
                    {item.status === 'sending' ? ` · ${CHAT_COPY.sending}` : null}
                  </p>
                  {item.status === 'failed' ? (
                    <p className="mt-1 text-sm" role="alert">
                      {CHAT_COPY.failed}{' '}
                      <Button variant="secondary" size="sm" onClick={() => void retry(item.id)}>
                        {CHAT_COPY.tryAgain}
                      </Button>
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="w-full text-center text-sm" style={muted}>
                  {item.kind === 'security-changed'
                    ? CHAT_COPY.securityChanged(name)
                    : item.kind === 'unreadable'
                      ? CHAT_COPY.unreadable
                      : CHAT_COPY.unsupported}
                </p>
              )}
            </li>
          ))}
          <li ref={end} aria-hidden="true" />
        </ol>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="flex-1">
          <label htmlFor={inputId} className="sr-only">
            {CHAT_COPY.composerLabel(name)}
          </label>
          <textarea
            id={inputId}
            value={draft}
            rows={2}
            maxLength={MAX_TEXT_LENGTH}
            disabled={state !== 'ready'}
            placeholder={CHAT_COPY.composerLabel(name)}
            className="w-full rounded-xl border p-2"
            style={{ borderColor: 'var(--color-border)', backgroundColor: 'var(--color-bg)' }}
            onChange={(e) => {
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
        </div>
        <Button type="submit" disabled={state !== 'ready' || draft.trim().length === 0}>
          {CHAT_COPY.send}
        </Button>
      </form>
    </div>
  );
}
