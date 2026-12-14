'use client';

/**
 * A chat whose match has ended (ADR-0031 i): the history on this device, read-only, and Report.
 * Nothing can be sent. Never says who ended the match or why.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useApolloClient } from '@apollo/client/react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import type { ChatItem } from '@/lib/chat/engine';
import { CHAT_COPY } from './chat-copy';
import { useChat } from './ChatProvider';
import type { PastMatchNode } from './PastMatches';
import { ReportDialog } from './ReportDialog';

const PAST: TypedDocumentNode<{ pastMatches: PastPage }> = gql(OPERATIONS.PastMatches.text);
const muted = { color: 'var(--color-text-muted)' };
/** Past matches are looked through a page at a time, up to this many pages. */
const MAX_PAGES = 20;

const time = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Johannesburg',
  }).format(new Date(iso));

interface PastPage {
  edges: { node: PastMatchNode }[];
  pageInfo: { endCursor: string | null; hasNextPage: boolean };
}

/** The past match's first name, or null when it isn't one of the member's. */
function usePastName(matchId: string): string | null | undefined {
  const client = useApolloClient();
  const [name, setName] = useState<string | null | undefined>();
  useEffect(() => {
    // An object, so the check after each await sees the cleanup's change.
    const run = { live: true };
    void (async () => {
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        let past: PastPage;
        try {
          const { data } = await client.query({
            query: PAST,
            variables: { first: 100, after },
            fetchPolicy: 'network-only',
          });
          if (!data) throw new Error('no data');
          past = data.pastMatches;
        } catch {
          break;
        }
        const found = past.edges.find((e) => e.node.id === matchId)?.node;
        if (found || !past.pageInfo.hasNextPage) {
          if (run.live) setName(found?.displayName ?? null);
          return;
        }
        after = past.pageInfo.endCursor;
      }
      if (run.live) setName(null);
    })();
    return () => {
      run.live = false;
    };
  }, [client, matchId]);
  return name;
}

export function EndedChat({ matchId }: { matchId: string }) {
  const { engine, version } = useChat();
  const name = usePastName(matchId);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);

  useEffect(() => {
    if (engine) void engine.history(matchId).then(setItems);
  }, [engine, matchId, version]);

  if (reported) return <p role="status">{CHAT_COPY.reportDone}</p>;
  if (name === undefined)
    return (
      <p role="status" style={muted}>
        Loading…
      </p>
    );
  if (name === null) return <p role="alert">{CHAT_COPY.gone}</p>;

  return (
    <div className="flex h-full flex-col gap-3">
      <h1 className="text-xl font-semibold">{CHAT_COPY.header(name)}</h1>
      <p>{CHAT_COPY.endedReport(name)}</p>
      {engine ? (
        <Button
          className="self-start"
          onClick={() => {
            setReporting(true);
          }}
        >
          {CHAT_COPY.report}
        </Button>
      ) : null}
      {items.length > 0 ? (
        <div role="log" aria-label={CHAT_COPY.header(name)} className="flex-1">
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
                      color:
                        item.from === 'me' ? 'var(--color-text-on-brand)' : 'var(--color-text)',
                    }}
                  >
                    <p className="whitespace-pre-wrap break-words">{item.body}</p>
                    <p className="mt-1 text-xs">
                      <time dateTime={item.sentAt}>{time(item.sentAt)}</time>
                    </p>
                  </div>
                ) : item.kind === 'card' ? (
                  item.from === 'me' && !item.shared ? null : (
                    <p className="w-full text-center text-sm" style={muted}>
                      {item.from === 'me'
                        ? CHAT_COPY.youShared(name)
                        : item.shared
                          ? CHAT_COPY.theyShared(name)
                          : CHAT_COPY.theyStopped(name)}
                    </p>
                  )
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
          </ol>
        </div>
      ) : null}
      {reporting && engine ? (
        <ReportDialog
          matchId={matchId}
          name={name}
          engine={engine}
          items={items}
          onClose={() => {
            setReporting(false);
          }}
          onDone={() => {
            setReporting(false);
            setReported(true);
          }}
        />
      ) : null}
    </div>
  );
}
