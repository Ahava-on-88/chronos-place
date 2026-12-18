'use client';

/**
 * Hidden words (M5.6): the member's own list, kept encrypted in this browser only and never sent
 * to the server. Received messages that contain one are hidden until the member shows them.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { ChatEngine } from '@/lib/chat/engine';
import { MAX_HIDDEN_WORDS, parseWords } from '@/lib/chat/filters';
import { CHAT_COPY, FILTER_COPY } from './chat-copy';

export function HiddenWordsDialog({
  engine,
  onClose,
}: {
  engine: Pick<ChatEngine, 'hiddenWords' | 'setHiddenWords'>;
  /** The saved list, or undefined when closed without saving. */
  onClose: (words?: string[]) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const helpId = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
    void engine.hiddenWords().then((words) => {
      setText(words.join(', '));
    });
  }, [engine]);

  const save = async () => {
    setBusy(true);
    try {
      onClose(await engine.setHiddenWords(parseWords(text)));
    } finally {
      setBusy(false);
    }
  };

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
        {FILTER_COPY.title}
      </h2>
      <p id={helpId} className="mt-2 text-sm">
        {FILTER_COPY.help}
      </p>
      <textarea
        aria-labelledby={headingId}
        aria-describedby={helpId}
        value={text}
        rows={4}
        maxLength={MAX_HIDDEN_WORDS * 42}
        className="mt-3 w-full rounded-xl border p-2"
        style={{ borderColor: 'var(--color-border)', backgroundColor: 'var(--color-bg)' }}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <div className="mt-6 flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            onClose();
          }}
        >
          {CHAT_COPY.cancel}
        </Button>
        <Button disabled={busy} onClick={() => void save()}>
          {FILTER_COPY.save}
        </Button>
      </div>
    </dialog>
  );
}
