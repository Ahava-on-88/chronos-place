'use client';

/**
 * One chat with a match (M4.3). Messages are decrypted on this device only; the list is a live
 * region so screen readers hear new messages, and every control has a visible label.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { ChatUnavailable } from '@/lib/chat/api';
import type { ChatItem, PhotoFile, VoiceFile } from '@/lib/chat/engine';
import { MAX_TEXT_LENGTH } from '@/lib/chat/message';
import { ConfirmDialog } from '@/components/discovery/ConfirmDialog';
import { messageOf } from '@/lib/graphql-errors';
import { SAFETY } from '@/lib/chat/safety-checks';
import { hides } from '@/lib/chat/filters';
import { CHAT_COPY, FILTER_COPY, SAFETY_COPY } from './chat-copy';
import { HiddenWordsDialog } from './HiddenWordsDialog';
import { EndedChat } from './EndedChat';
import { HealthCardDialog } from './HealthCardDialog';
import { ChatFile } from './ChatFile';
import { MediaComposer } from './MediaComposer';
import { ReportDialog } from './ReportDialog';
import { useChat } from './ChatProvider';

const MATCHES: TypedDocumentNode<{
  matches: { edges: { node: { id: string; profile: { id: string; displayName: string } } }[] };
}> = gql(OPERATIONS.Matches.text);
const SHARE = gql(OPERATIONS.ShareHealthCard.text);
const REVOKE = gql(OPERATIONS.RevokeHealthShare.text);
const muted = { color: 'var(--color-text-muted)' };

const time = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Johannesburg',
  }).format(new Date(iso));

export function ChatThread({ matchId }: { matchId: string }) {
  const { state, engine, version, setViewing } = useChat();
  const { data, loading } = useQuery(MATCHES, {
    fetchPolicy: 'network-only',
    variables: { first: 50 },
  });
  const match = data?.matches.edges.find((e) => e.node.id === matchId)?.node;
  const name = match?.profile.displayName ?? '';
  const [items, setItems] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState('');
  /** A draft held back for "Send anyway", and whether to show support lines (M5.4, on device). */
  const [held, setHeld] = useState<string | undefined>();
  const [support, setSupport] = useState(false);
  /** Hidden words (M5.6) and the messages the member chose to show anyway. */
  const [hiddenWords, setHiddenWords] = useState<string[]>([]);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [gone, setGone] = useState(false);
  const [dialog, setDialog] = useState<'share' | 'stop' | 'view' | 'report' | undefined>();
  const [reported, setReported] = useState<'kept' | 'blocked' | undefined>();
  const [scope, setScope] = useState<'CONDITIONS_ONLY' | 'FULL'>('CONDITIONS_ONLY');
  const [cardError, setCardError] = useState<string | undefined>();
  const [share, sharing] = useMutation(SHARE);
  const [revoke, revoking] = useMutation(REVOKE);
  const inputId = useId();
  const scopeName = useId();
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    setViewing(matchId);
    return () => {
      setViewing(undefined);
    };
  }, [matchId, setViewing]);

  const reload = useCallback(async () => {
    if (!engine) return;
    // Words first, so a filtered message is never drawn before it is hidden.
    setHiddenWords(await engine.hiddenWords());
    setItems(await engine.history(matchId));
  }, [engine, matchId]);

  useEffect(() => {
    void reload();
  }, [reload, version]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length]);

  // After "Report and block" the chat is gone; the thank-you stays.
  if (reported === 'blocked') return <p role="status">{CHAT_COPY.reportDone}</p>;
  if (loading && !data)
    return (
      <p role="status" style={muted}>
        Loading…
      </p>
    );
  // An ended match opens read-only, so the member can still report (ADR-0031 i).
  if (!match || gone) return <EndedChat matchId={matchId} />;
  if (state === 'verify') return <p role="alert">{CHAT_COPY.verifyFirst}</p>;
  if (state === 'unavailable') return <p role="alert">{CHAT_COPY.unavailable}</p>;

  const fail = (error: unknown) => {
    if (error instanceof ChatUnavailable) setGone(true);
    else setProblem(CHAT_COPY.unavailable);
  };

  const send = async (confirmed = false) => {
    if (!engine) return;
    const text = draft.trim();
    if (text.length === 0) return;
    if (text.length > MAX_TEXT_LENGTH) {
      setProblem(CHAT_COPY.tooLong);
      return;
    }
    const check = SAFETY.outgoing(text);
    if (check.distress) setSupport(true);
    if (check.unkind && !confirmed) {
      setHeld(text);
      return;
    }
    setHeld(undefined);
    setProblem(undefined);
    setDraft('');
    try {
      await engine.send(matchId, text);
    } catch (error) {
      fail(error);
    }
    await reload();
  };

  /** Photo and voice-note failures show on the item, with Try again, like a message. */
  const sendFile = async (file: { photo: PhotoFile } | { voice: VoiceFile }) => {
    if (!engine) return;
    setProblem(undefined);
    try {
      if ('photo' in file) await engine.sendPhoto(matchId, file.photo);
      else await engine.sendVoice(matchId, file.voice);
    } catch (error) {
      if (error instanceof ChatUnavailable) setGone(true);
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

  const cards = items.filter((i) => i.kind === 'card');
  const lastMine = cards.filter((c) => c.from === 'me').at(-1);
  const lastTheirs = cards.filter((c) => c.from === 'them').at(-1);
  const sharingNow = lastMine?.shared === true && lastMine.status !== 'failed';

  /** Grant (or revoke) through the Disclosure Service first; the chat line only points to it. */
  const changeShare = async (shared: boolean) => {
    if (!engine) return;
    setCardError(undefined);
    try {
      if (shared) await share({ variables: { matchId, scope } });
      else await revoke({ variables: { accountId: match.profile.id } });
    } catch (error) {
      setCardError(messageOf(error));
      return;
    }
    setDialog(undefined);
    try {
      await engine.sendCard(matchId, shared);
    } catch (error) {
      fail(error);
    }
    await reload();
  };

  const cardLine = (item: Extract<ChatItem, { kind: 'card' }>) => {
    if (item.from === 'me' && !item.shared) return null;
    const text =
      item.from === 'me'
        ? CHAT_COPY.youShared(name)
        : item.shared
          ? CHAT_COPY.theyShared(name)
          : CHAT_COPY.theyStopped(name);
    return (
      <div className="w-full text-center text-sm" style={muted}>
        <p>{text}</p>
        {item.status === 'failed' ? (
          <p role="alert">
            {CHAT_COPY.failed}{' '}
            <Button variant="secondary" size="sm" onClick={() => void retry(item.id)}>
              {CHAT_COPY.tryAgain}
            </Button>
          </p>
        ) : null}
        {item.from === 'them' && item.shared && item === lastTheirs ? (
          <Button
            variant="secondary"
            size="sm"
            className="mt-1"
            onClick={() => {
              setDialog('view');
            }}
          >
            {CHAT_COPY.viewCard}
          </Button>
        ) : null}
        {item.from === 'me' && item === lastMine && sharingNow ? (
          <Button
            variant="ghost"
            size="sm"
            className="mt-1"
            onClick={() => {
              setCardError(undefined);
              setDialog('stop');
            }}
          >
            {CHAT_COPY.stopSharing}
          </Button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{CHAT_COPY.header(name)}</h1>
        {engine ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDialog('report');
            }}
          >
            {CHAT_COPY.report}
          </Button>
        ) : null}
      </div>
      {reported === 'kept' ? <p role="status">{CHAT_COPY.reportDone}</p> : null}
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
                (item.kind === 'message' || item.kind === 'photo' || item.kind === 'voice') &&
                item.from === 'me'
                  ? 'flex justify-end'
                  : 'flex justify-start'
              }
            >
              {item.kind === 'card' ? (
                cardLine(item)
              ) : (item.kind === 'photo' || item.kind === 'voice') && engine ? (
                <div
                  className="max-w-[80%] rounded-2xl px-3 py-2"
                  style={{ backgroundColor: 'var(--color-bg-muted)', color: 'var(--color-text)' }}
                >
                  <ChatFile engine={engine} matchId={matchId} item={item} name={name} />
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
              ) : item.kind === 'message' ? (
                <div
                  className="max-w-[80%] rounded-2xl px-3 py-2"
                  style={{
                    backgroundColor:
                      item.from === 'me' ? 'var(--color-primary)' : 'var(--color-bg-muted)',
                    color: item.from === 'me' ? 'var(--color-text-on-brand)' : 'var(--color-text)',
                  }}
                >
                  {item.from === 'them' && !shown.has(item.id) && hides(item.body, hiddenWords) ? (
                    <p className="text-sm">
                      {FILTER_COPY.hidden}{' '}
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setShown(new Set([...shown, item.id]));
                        }}
                      >
                        {FILTER_COPY.show}
                      </Button>
                    </p>
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{item.body}</p>
                  )}
                  {item.from === 'them' && (shown.has(item.id) || !hides(item.body, hiddenWords))
                    ? SAFETY.incoming(item.body).map((kind) => (
                        <p
                          key={kind}
                          role="note"
                          className="mt-2 rounded-xl border p-2 text-sm"
                          style={{ borderColor: 'var(--color-border)' }}
                        >
                          {SAFETY_COPY.warnings[kind]}{' '}
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setDialog('report');
                            }}
                          >
                            {SAFETY_COPY.reportThis}
                          </Button>
                        </p>
                      ))
                    : null}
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
      {support ? (
        <section
          aria-label={SAFETY_COPY.distressTitle}
          className="rounded-xl border p-3 text-sm"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <p className="font-medium">{SAFETY_COPY.distressTitle}</p>
          <p>{SAFETY_COPY.distressBody}</p>
          <ul className="mt-2 space-y-1">
            {SAFETY.supportLines.map((line) => (
              <li key={line.phone}>
                {line.name}:{' '}
                <a className="underline" href={`tel:${line.phone.replace(/\s/g, '')}`}>
                  {line.phone}
                </a>{' '}
                ({line.hours})
              </li>
            ))}
          </ul>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => {
              setSupport(false);
            }}
          >
            {SAFETY_COPY.dismiss}
          </Button>
        </section>
      ) : null}
      <ConfirmDialog
        open={held !== undefined}
        message={`${SAFETY_COPY.unkindTitle} ${SAFETY_COPY.unkindConfirm}`}
        confirmLabel={SAFETY_COPY.sendAnyway}
        confirmVariant="primary"
        onConfirm={() => void send(true)}
        onCancel={() => {
          setHeld(undefined);
        }}
      />
      {state === 'ready' && !sharingNow ? (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => {
            setCardError(undefined);
            setDialog('share');
          }}
        >
          {CHAT_COPY.shareCard}
        </Button>
      ) : null}
      <ConfirmDialog
        open={dialog === 'share'}
        message={CHAT_COPY.shareConfirm(name)}
        confirmLabel={CHAT_COPY.share}
        confirmVariant="primary"
        busy={sharing.loading}
        error={cardError}
        onConfirm={() => void changeShare(true)}
        onCancel={() => {
          setDialog(undefined);
        }}
      >
        <fieldset className="mt-4 space-y-2">
          <legend className="sr-only">{CHAT_COPY.shareCard}</legend>
          {(
            [
              ['CONDITIONS_ONLY', CHAT_COPY.scopeConditions],
              ['FULL', CHAT_COPY.scopeFull],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="touch-target flex items-center gap-2">
              <input
                type="radio"
                name={scopeName}
                value={value}
                checked={scope === value}
                onChange={() => {
                  setScope(value);
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === 'stop'}
        message={CHAT_COPY.stopConfirm(name)}
        confirmLabel={CHAT_COPY.stopSharing}
        busy={revoking.loading}
        error={cardError}
        onConfirm={() => void changeShare(false)}
        onCancel={() => {
          setDialog(undefined);
        }}
      />
      {dialog === 'report' && engine ? (
        <ReportDialog
          matchId={matchId}
          name={name}
          engine={engine}
          items={items}
          onClose={() => {
            setDialog(undefined);
          }}
          onDone={(blocked) => {
            setDialog(undefined);
            setReported(blocked ? 'blocked' : 'kept');
          }}
        />
      ) : null}
      {dialog === 'view' ? (
        <HealthCardDialog
          accountId={match.profile.id}
          onClose={() => {
            setDialog(undefined);
          }}
        />
      ) : null}
      {state === 'ready' ? (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => {
            setFiltersOpen(true);
          }}
        >
          {FILTER_COPY.open}
        </Button>
      ) : null}
      {filtersOpen && engine ? (
        <HiddenWordsDialog
          engine={engine}
          onClose={(words) => {
            if (words) setHiddenWords(words);
            setFiltersOpen(false);
          }}
        />
      ) : null}
      <MediaComposer
        disabled={state !== 'ready'}
        onSendPhoto={(photo) => sendFile({ photo })}
        onSendVoice={(voice) => sendFile({ voice })}
      />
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
