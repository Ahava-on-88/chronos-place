'use client';

/**
 * The match moment (TASKS M3.5). A modal dialog announced to screen readers; focus starts on
 * "Keep browsing" and Escape closes it. Messaging arrives in M4.
 */
import Link from 'next/link';
import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { MATCH_COPY } from './discovery-copy';

export function MatchDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (name !== null && !dialog.open) {
      dialog.showModal();
      actionsRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    } else if (name === null && dialog.open) {
      dialog.close();
    }
  }, [name]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="max-w-sm rounded-2xl p-6 text-center backdrop:bg-black/60"
      style={{ backgroundColor: 'var(--color-bg)', color: 'var(--color-text)' }}
    >
      <h2 id={headingId} className="text-2xl font-semibold">
        {MATCH_COPY.heading}
      </h2>
      <div id={bodyId} className="mt-3 space-y-1">
        <p>{name === null ? '' : MATCH_COPY.body(name)}</p>
        <p className="text-sm" style={{ color: 'var(--color-text-muted)' }}>
          {MATCH_COPY.messagesSoon}
        </p>
      </div>
      <div ref={actionsRef} className="mt-6 flex flex-col gap-3">
        <Button fullWidth onClick={onClose}>
          {MATCH_COPY.keepBrowsing}
        </Button>
        <Link
          href="/matches"
          className="touch-target inline-flex items-center justify-center underline"
        >
          {MATCH_COPY.seeMatches}
        </Link>
      </div>
    </dialog>
  );
}
