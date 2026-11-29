'use client';

/**
 * One member's card in the feed (TASKS M3.5). Pass and Like are always buttons of at least 44 px;
 * on touch screens the card can also be swiped, and the arrow keys work while it has focus
 * (approved). Distance is whole kilometres from the gateway, never finer (rule 8).
 */
import type { Photo, Prompt } from '@chronos/contracts/graphql/types';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { type Decision, keyDecision, swipeDecision } from '@/lib/discovery';
import { FEED_COPY } from './discovery-copy';

export interface CardProfile {
  id: string;
  displayName: string;
  age: number;
  bio: string | null;
  areaLabel: string | null;
  distanceKm: number | null;
  verified: boolean;
  photos: Pick<Photo, 'id' | 'url' | 'width' | 'height'>[];
  prompts: Prompt[];
}

export interface ProfileCardProps {
  profile: CardProfile;
  busy: boolean;
  onDecide: (decision: Decision) => void;
  onBlock: () => void;
}

const muted = { color: 'var(--color-text-muted)' };

export function ProfileCard({ profile, busy, onDecide, onBlock }: ProfileCardProps) {
  const [photo, setPhoto] = useState(0);
  const [dx, setDx] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const start = useRef<{ x: number; id: number } | null>(null);
  const width = useRef(1);
  const current = profile.photos[photo];
  const where = [
    profile.areaLabel,
    profile.distanceKm === null ? null : `${String(profile.distanceKm)} km away`,
  ]
    .filter(Boolean)
    .join(' · ');

  const decide = useRef(onDecide);
  decide.current = (decision: Decision) => {
    if (!busy) onDecide(decision);
  };

  // Touch swipes (approved), added directly: the buttons below stay the main way, and a mouse
  // uses them. Left passes, right likes, past the threshold only.
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      start.current = { x: e.clientX, id: e.pointerId };
      width.current = card.getBoundingClientRect().width;
    };
    const move = (e: PointerEvent) => {
      if (start.current?.id === e.pointerId) setDx(e.clientX - start.current.x);
    };
    const up = (e: PointerEvent) => {
      if (start.current?.id !== e.pointerId) return;
      const decision = swipeDecision(e.clientX - start.current.x, width.current);
      start.current = null;
      setDx(0);
      if (decision) decide.current(decision);
    };
    const cancel = () => {
      start.current = null;
      setDx(0);
    };
    card.addEventListener('pointerdown', down);
    card.addEventListener('pointermove', move);
    card.addEventListener('pointerup', up);
    card.addEventListener('pointercancel', cancel);
    return () => {
      card.removeEventListener('pointerdown', down);
      card.removeEventListener('pointermove', move);
      card.removeEventListener('pointerup', up);
      card.removeEventListener('pointercancel', cancel);
    };
  }, []);

  // The approved arrow keys, while no dialog is open and nothing is being typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, dialog[open]')) return;
      if (document.querySelector('dialog[open]')) return;
      const decision = keyDecision(e.key);
      if (decision) {
        e.preventDefault();
        decide.current(decision);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <article
      ref={cardRef}
      aria-label={`${profile.displayName}, ${String(profile.age)}`}
      className="relative overflow-hidden rounded-2xl border"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-bg)',
        transform:
          dx === 0 ? undefined : `translateX(${String(dx)}px) rotate(${String(dx / 40)}deg)`,
        touchAction: 'pan-y',
      }}
    >
      <div className="relative" style={{ backgroundColor: 'var(--color-bg-muted)' }}>
        {current ? (
          <img
            src={current.url}
            alt={`${profile.displayName} (${String(photo + 1)} of ${String(profile.photos.length)})`}
            width={current.width}
            height={current.height}
            className="aspect-[4/5] w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="aspect-[4/5] w-full" aria-hidden="true" />
        )}
        {profile.photos.length > 1 ? (
          <div className="absolute inset-x-0 bottom-2 flex justify-center gap-2">
            {profile.photos.map((p, i) => (
              <button
                key={p.id}
                type="button"
                aria-label={`Photo ${String(i + 1)} of ${String(profile.photos.length)}`}
                aria-pressed={i === photo}
                onClick={() => {
                  setPhoto(i);
                }}
                className="touch-target inline-flex items-center justify-center"
              >
                <span
                  aria-hidden="true"
                  className="block h-2 w-2 rounded-full"
                  style={{
                    backgroundColor:
                      i === photo ? 'var(--color-text-on-brand)' : 'rgba(255,255,255,0.5)',
                  }}
                />
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold">
              {profile.displayName}, <span style={muted}>{profile.age}</span>
            </h2>
            {where ? (
              <p className="text-sm" style={muted}>
                {where}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            {profile.verified ? <Badge variant="success">✓ Verified</Badge> : null}
            <div className="relative">
              <button
                type="button"
                aria-label={`More options for ${profile.displayName}`}
                aria-expanded={menuOpen}
                aria-haspopup="true"
                onClick={() => {
                  setMenuOpen(!menuOpen);
                }}
                className="touch-target inline-flex items-center justify-center rounded-lg text-xl"
              >
                <span aria-hidden="true">⋯</span>
              </button>
              {menuOpen ? (
                <div
                  className="absolute right-0 z-10 mt-1 rounded-lg border p-1 shadow"
                  style={{ backgroundColor: 'var(--color-bg)', borderColor: 'var(--color-border)' }}
                >
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setMenuOpen(false);
                      onBlock();
                    }}
                  >
                    Block
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        {profile.bio ? <p className="whitespace-pre-line">{profile.bio}</p> : null}
        {profile.prompts.map((prompt) => (
          <div key={prompt.id}>
            <h3 className="text-sm font-medium" style={muted}>
              {prompt.question}
            </h3>
            <p>{prompt.answer}</p>
          </div>
        ))}
        <div className="flex gap-3 pt-2">
          <Button
            variant="secondary"
            size="lg"
            fullWidth
            disabled={busy}
            aria-label={FEED_COPY.passOn(profile.displayName)}
            aria-keyshortcuts="ArrowLeft"
            onClick={() => {
              decide.current('pass');
            }}
          >
            {FEED_COPY.pass}
          </Button>
          <Button
            size="lg"
            fullWidth
            disabled={busy}
            aria-label={FEED_COPY.likeName(profile.displayName)}
            aria-keyshortcuts="ArrowRight"
            onClick={() => {
              decide.current('like');
            }}
          >
            {FEED_COPY.like}
          </Button>
        </div>
      </div>
    </article>
  );
}
