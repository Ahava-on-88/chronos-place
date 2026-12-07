'use client';

/**
 * Sign out (M4.3, approved 2026-12-01). The one sign-out that also deletes this browser's chat
 * database, after confirmation; idle sign-out and quick exit keep it, locked to the member.
 */
import { useState } from 'react';
import { ConfirmDialog } from '@/components/discovery/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { deleteChatDatabase } from '@/lib/chat/store';
import { sendSignOut } from '@/lib/sign-out';
import { CHAT_COPY } from './chat-copy';
import { useChat } from './ChatProvider';

export function SignOut() {
  const { accountId } = useChat();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const signOut = async () => {
    setBusy(true);
    if (accountId) await deleteChatDatabase(accountId).catch(() => undefined);
    await sendSignOut();
    window.location.assign('/');
  };

  return (
    <>
      <p className="text-sm" style={{ color: 'var(--color-text-muted)' }}>
        {CHAT_COPY.history}
      </p>
      <Button
        variant="secondary"
        className="mt-3"
        onClick={() => {
          setOpen(true);
        }}
      >
        {CHAT_COPY.signOut}
      </Button>
      <ConfirmDialog
        open={open}
        message={CHAT_COPY.signOutConfirm}
        confirmLabel={CHAT_COPY.signOut}
        busy={busy}
        onConfirm={() => void signOut()}
        onCancel={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
