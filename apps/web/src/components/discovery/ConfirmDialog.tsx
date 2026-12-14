'use client';

/**
 * A confirmation before something that cannot be undone from here (unmatch, block, unblock).
 * The native modal dialog keeps keyboard focus inside and closes on Escape; focus starts on
 * Cancel, the safe choice, and returns to where it was.
 */
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/Button';

export interface ConfirmDialogProps {
  open: boolean;
  message: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
  /** Choices shown under the message (the health card scope). */
  children?: ReactNode;
  /** Destructive by default; sharing uses the primary style. */
  confirmVariant?: 'destructive' | 'primary';
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const messageId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (props.open && !dialog.open) {
      dialog.showModal();
      // Cancel is first: the safe choice gets focus.
      actionsRef.current?.querySelector('button')?.focus();
    } else if (!props.open && dialog.open) {
      dialog.close();
    }
  }, [props.open]);

  return (
    <dialog
      ref={ref}
      aria-describedby={messageId}
      aria-label={props.confirmLabel}
      onCancel={(e) => {
        e.preventDefault();
        props.onCancel();
      }}
      className="max-w-sm rounded-2xl p-6 backdrop:bg-black/50"
      style={{ backgroundColor: 'var(--color-bg)', color: 'var(--color-text)' }}
    >
      <p id={messageId} className="text-base">
        {props.message}
      </p>
      {props.children}
      {props.error ? (
        <p
          role="alert"
          className="mt-3 text-sm font-medium"
          style={{ color: 'var(--color-destructive)' }}
        >
          {props.error}
        </p>
      ) : null}
      <div ref={actionsRef} className="mt-6 flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={props.onCancel}>
          Cancel
        </Button>
        <Button
          variant={props.confirmVariant ?? 'destructive'}
          isLoading={props.busy === true}
          onClick={props.onConfirm}
        >
          {props.confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
