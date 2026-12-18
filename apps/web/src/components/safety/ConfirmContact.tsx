'use client';

/**
 * A trusted contact agrees to look out for a member (ADR-0034). The code is in the link's
 * fragment, so it never reaches a server log; it is read once and removed from the address bar
 * and history. Nothing here names the app.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation } from '@apollo/client/react';
import { useEffect, useRef, useState } from 'react';
import { OPERATIONS } from '@/graphql/operations.generated';
import { codeOf } from '@/lib/graphql-errors';

const CONFIRM: TypedDocumentNode<
  { confirmTrustedContact: { memberName: string } },
  { linkCode: string }
> = gql(OPERATIONS.ConfirmTrustedContact.text);

const LINK_CODE = /^#([A-Za-z0-9_-]{43})$/;

type State =
  | { step: 'working' }
  | { step: 'agreed'; memberName: string }
  | { step: 'expired' }
  | { step: 'incomplete' }
  | { step: 'failed' };

export function ConfirmContact() {
  const [state, setState] = useState<State>({ step: 'working' });
  const [confirm] = useMutation(CONFIRM);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const match = LINK_CODE.exec(window.location.hash);
    // Drop the code from the address bar and this history entry straight away.
    window.history.replaceState(null, '', window.location.pathname);
    if (!match?.[1]) {
      setState({ step: 'incomplete' });
      return;
    }
    confirm({ variables: { linkCode: match[1] } })
      .then(({ data }) => {
        setState(
          data
            ? { step: 'agreed', memberName: data.confirmTrustedContact.memberName }
            : { step: 'failed' },
        );
      })
      .catch((err: unknown) => {
        setState({ step: codeOf(err) === 'NOT_FOUND' ? 'expired' : 'failed' });
      });
  }, [confirm]);

  return (
    <div aria-live="polite" className="space-y-3">
      {state.step === 'working' && <p>One moment…</p>}
      {state.step === 'agreed' && (
        <>
          <p className="text-lg">
            Thank you. You&apos;re now {state.memberName}&apos;s safety contact.
          </p>
          <p>
            If {state.memberName} doesn&apos;t check in after meeting someone, we&apos;ll email you
            from &quot;Safety check-in&quot; with any plans they shared. You don&apos;t need to do
            anything else now.
          </p>
          <p>You can close this page.</p>
        </>
      )}
      {state.step === 'expired' && (
        <p>
          This link has expired or was already used. If you were expecting it, ask the person who
          chose you to send a new one.
        </p>
      )}
      {state.step === 'incomplete' && (
        <p>This link isn&apos;t complete. Open it again from the email, or copy all of it.</p>
      )}
      {state.step === 'failed' && (
        <p role="alert">Something went wrong. Open the link from the email again in a moment.</p>
      )}
    </div>
  );
}
