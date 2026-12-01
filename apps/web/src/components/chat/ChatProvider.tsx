'use client';

/**
 * The member's chat engine for the whole signed-in app (M4.3): opens their own encrypted chat
 * database, loads the encryption module, publishes the device, and keeps the inbox current (socket
 * nudges, every 30 seconds, and when the tab comes back). The tab title shows only how many chats
 * have new messages, never who or what.
 */
import { gql, useApolloClient, useQuery } from '@apollo/client';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { OPERATIONS } from '@/graphql/operations.generated';
import { ChatEngine, browserLock } from '@/lib/chat/engine';
import { graphqlChatApi } from '@/lib/chat/graphql-api';
import { socketSignal } from '@/lib/chat/socket-signal';
import { IndexedDbStore } from '@/lib/chat/store';
import { startSyncLoop } from '@/lib/chat/sync-loop';
import { ChatVault } from '@/lib/chat/vault';
import { loadChatCrypto } from '@/lib/chat/wasm-crypto';
import { CHAT_COPY } from './chat-copy';

const ACCOUNT = gql(OPERATIONS.Account.text);

export type ChatState = 'loading' | 'ready' | 'verify' | 'unavailable';

interface ChatContextValue {
  state: ChatState;
  engine: ChatEngine | undefined;
  accountId: string | undefined;
  /** Bumped whenever a chat changes; components re-read their history. */
  version: number;
  /** The chat on screen, whose new messages don't count as unread. */
  setViewing: (matchId: string | undefined) => void;
}

const ChatContext = createContext<ChatContextValue>({
  state: 'loading',
  engine: undefined,
  accountId: undefined,
  version: 0,
  setViewing: () => undefined,
});

export const useChat = () => useContext(ChatContext);

const codeOf = (error: unknown) =>
  (error as { graphQLErrors?: { extensions?: { code?: unknown } }[] }).graphQLErrors?.[0]
    ?.extensions?.code;

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const client = useApolloClient();
  const { data } = useQuery<{ account: { id: string; status: string } }>(ACCOUNT);
  const accountId = data?.account.id;
  const [state, setState] = useState<ChatState>('loading');
  const [engine, setEngine] = useState<ChatEngine | undefined>();
  const [version, setVersion] = useState(0);
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const viewing = useRef<string | undefined>(undefined);
  const baseTitle = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!accountId) return;
    let stop: (() => void) | undefined;
    // Set by the cleanup below, which the type checker can't see from inside the async work.
    const run = { cancelled: false };
    void (async () => {
      try {
        const crypto = await loadChatCrypto();
        const chat = new ChatEngine({
          api: graphqlChatApi(client),
          crypto,
          vault: new ChatVault(new IndexedDbStore(accountId)),
          lock: browserLock(),
          onChange: () => {
            setVersion((v) => v + 1);
          },
        });
        await chat.ready();
        if (run.cancelled) return;
        setEngine(chat);
        setState('ready');
        stop = startSyncLoop({
          sync: async () => {
            const changed = await chat.sync();
            const elsewhere = [...changed].filter((id) => id !== viewing.current);
            if (elsewhere.length > 0) setUnread((u) => new Set([...u, ...elsewhere]));
          },
          signal: socketSignal(),
          visibility: document,
        });
      } catch (error) {
        if (!run.cancelled)
          setState(codeOf(error) === 'VERIFICATION_REQUIRED' ? 'verify' : 'unavailable');
      }
    })();
    return () => {
      run.cancelled = true;
      stop?.();
    };
  }, [accountId, client]);

  useEffect(() => {
    if (unread.size > 0) {
      baseTitle.current ??= document.title;
      document.title = CHAT_COPY.title(unread.size, baseTitle.current);
    } else if (baseTitle.current !== undefined) {
      document.title = baseTitle.current;
      baseTitle.current = undefined;
    }
  }, [unread]);

  const value = useMemo<ChatContextValue>(
    () => ({
      state,
      engine,
      accountId,
      version,
      setViewing: (matchId) => {
        viewing.current = matchId;
        if (matchId)
          setUnread((u) => {
            if (!u.has(matchId)) return u;
            const next = new Set(u);
            next.delete(matchId);
            return next;
          });
      },
    }),
    [state, engine, accountId, version],
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}
