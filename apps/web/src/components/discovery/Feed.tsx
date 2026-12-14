'use client';

/**
 * The discovery feed (TASKS M3.5): one card at a time, Pass and Like, the match moment, and why
 * the feed is empty. Feed responses are never kept: the condition filter's state is the member's
 * own health-related setting, so every feed query runs with fetchPolicy `no-cache`.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import type { ConditionFilterState, FeedStatus } from '@chronos/contracts/graphql/types';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { type Decision, REFILL_AT } from '@/lib/discovery';
import { messageOf } from '@/lib/graphql-errors';
import { blurCoordinate } from '@/lib/onboarding';
import { ConfirmDialog } from './ConfirmDialog';
import { FEED_COPY, FILTER_NOTES, MATCHES_COPY } from './discovery-copy';
import { MatchDialog } from './MatchDialog';
import { type CardProfile, ProfileCard } from './ProfileCard';

const FEED = gql(OPERATIONS.Feed.text);
const LIKE = gql(OPERATIONS.Like.text);
const PASS = gql(OPERATIONS.Pass.text);
const BLOCK = gql(OPERATIONS.Block.text);
const SET_AREA = gql(OPERATIONS.SetArea.text);
const NO_CACHE = { fetchPolicy: 'no-cache' } as const;
const PAGE = 20;

interface FeedData {
  feed: {
    status: FeedStatus;
    conditionFilter: ConditionFilterState;
    edges: { node: CardProfile }[];
    pageInfo: { endCursor: string | null; hasNextPage: boolean };
  };
}

const muted = { color: 'var(--color-text-muted)' };

export function Feed() {
  const first = useQuery(FEED as TypedDocumentNode<FeedData>, {
    ...NO_CACHE,
    variables: { first: PAGE },
  });
  const [queue, setQueue] = useState<CardProfile[]>([]);
  const [cursor, setCursor] = useState<{ after: string | null; more: boolean }>({
    after: null,
    more: false,
  });
  const [filter, setFilter] = useState<ConditionFilterState>('OFF');
  const [matched, setMatched] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<CardProfile | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [areaError, setAreaError] = useState(false);
  const seen = useRef(new Set<string>());
  const refilling = useRef(false);

  const [like, liking] = useMutation(
    LIKE as TypedDocumentNode<{
      like: { matched: boolean; match: { profile: { displayName: string } } | null };
    }>,
  );
  const [pass, passing] = useMutation(PASS);
  const [block, blockingCall] = useMutation(BLOCK);
  const [setArea, settingArea] = useMutation(SET_AREA);

  const take = useCallback((data: FeedData['feed']) => {
    setFilter(data.conditionFilter);
    setCursor({ after: data.pageInfo.endCursor, more: data.pageInfo.hasNextPage });
    const fresh = data.edges.map((e) => e.node).filter((p) => !seen.current.has(p.id));
    for (const p of fresh) seen.current.add(p.id);
    setQueue((q) => [...q, ...fresh]);
  }, []);

  useEffect(() => {
    if (first.data) take(first.data.feed);
  }, [first.data, take]);

  // Fetch the next page before the member runs out.
  useEffect(() => {
    if (queue.length > REFILL_AT || !cursor.more || refilling.current) return;
    refilling.current = true;
    void first
      .refetch({ first: PAGE, after: cursor.after })
      .then((r) => {
        if (r.data) take(r.data.feed);
      })
      .catch(() => undefined)
      .finally(() => {
        refilling.current = false;
      });
  }, [queue.length, cursor, first, take]);

  const current = queue[0];
  const busy = liking.loading || passing.loading;
  const next = () => {
    setQueue((q) => q.slice(1));
  };

  const decide = async (decision: Decision) => {
    if (!current) return;
    setError(undefined);
    try {
      if (decision === 'like') {
        const r = await like({ variables: { accountId: current.id } });
        if (r.data?.like.matched === true)
          setMatched(r.data.like.match?.profile.displayName ?? current.displayName);
      } else {
        await pass({ variables: { accountId: current.id } });
      }
      next();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const shareArea = () => {
    setAreaError(false);
    if (!('geolocation' in navigator)) {
      setAreaError(true);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        void setArea({
          variables: {
            location: {
              latitude: blurCoordinate(position.coords.latitude),
              longitude: blurCoordinate(position.coords.longitude),
            },
          },
        })
          .then(() => first.refetch({ first: PAGE, after: null }))
          .catch(() => {
            setAreaError(true);
          });
      },
      () => {
        setAreaError(true);
      },
      // Coarse is enough: it is rounded to about 1 km anyway.
      { enableHighAccuracy: false, maximumAge: 10 * 60 * 1000, timeout: 15_000 },
    );
  };

  if (first.loading && queue.length === 0) {
    return (
      <p className="p-4" role="status" style={muted}>
        Loading…
      </p>
    );
  }
  if (first.error && queue.length === 0) {
    return (
      <p className="p-4" role="alert">
        {messageOf(first.error)}
      </p>
    );
  }

  const status = first.data?.feed.status ?? 'OK';
  const note = FILTER_NOTES[filter];

  return (
    <section className="mx-auto max-w-sm space-y-4 p-4" aria-label="Discover">
      <h1 className="sr-only">Discover</h1>
      {note ? (
        <p
          role="status"
          className="rounded-lg p-3 text-sm"
          style={{ backgroundColor: 'var(--color-bg-muted)' }}
        >
          {note}
        </p>
      ) : null}

      {status === 'LOCATION_REQUIRED' ? (
        <div className="space-y-3 text-center">
          <p>{FEED_COPY.noArea}</p>
          <Button isLoading={settingArea.loading} onClick={shareArea}>
            {FEED_COPY.setArea}
          </Button>
          {areaError ? (
            <p role="alert" className="text-sm font-medium">
              We could not get your location.
            </p>
          ) : null}
        </div>
      ) : status === 'PROFILE_REQUIRED' ? (
        <div className="space-y-3 text-center">
          <p>{FEED_COPY.noProfile}</p>
          <Link href="/onboarding" className="touch-target inline-flex items-center underline">
            {FEED_COPY.finishProfile}
          </Link>
        </div>
      ) : current ? (
        <ProfileCard
          key={current.id}
          profile={current}
          busy={busy}
          onDecide={(d) => {
            void decide(d);
          }}
          onBlock={() => {
            setBlocking(current);
          }}
        />
      ) : (
        <p className="text-center" role="status">
          {FEED_COPY.empty}
        </p>
      )}

      {error ? (
        <p
          role="alert"
          className="text-sm font-medium"
          style={{ color: 'var(--color-destructive)' }}
        >
          {error}
        </p>
      ) : null}

      <MatchDialog
        name={matched}
        onClose={() => {
          setMatched(null);
        }}
      />
      <ConfirmDialog
        open={blocking !== null}
        message={blocking ? MATCHES_COPY.blockConfirm(blocking.displayName) : ''}
        confirmLabel={MATCHES_COPY.block}
        busy={blockingCall.loading}
        onCancel={() => {
          setBlocking(null);
        }}
        onConfirm={() => {
          if (!blocking) return;
          void block({ variables: { accountId: blocking.id } })
            .then(() => {
              setQueue((q) => q.filter((p) => p.id !== blocking.id));
              setBlocking(null);
            })
            .catch((e: unknown) => {
              setBlocking(null);
              setError(messageOf(e));
            });
        }}
      />
    </section>
  );
}
