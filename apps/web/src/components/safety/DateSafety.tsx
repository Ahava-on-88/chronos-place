'use client';

/**
 * Date safety (TASKS M5.7, ADR-0034): tips before a first meeting, a trusted contact who agrees by
 * email, and a check-in timer. If the member doesn't check in by the time, the contact is emailed
 * from "Safety check-in"; the email never names the app. Nothing here is about health.
 */
import { gql, type TypedDocumentNode } from '@apollo/client';
import { useMutation, useQuery } from '@apollo/client/react';
import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { OPERATIONS } from '@/graphql/operations.generated';
import { codeOf, messageOf } from '@/lib/graphql-errors';
import { formatDue, timeLeft } from '@/lib/check-in-time';

interface Contact {
  name: string;
  emailHint: string;
  confirmed: boolean;
}
interface CheckIn {
  id: string;
  dueAt: string;
  plans: string | null;
  alertedAt: string | null;
}

const DATE_SAFETY: TypedDocumentNode<{
  dateSafety: { trustedContact: Contact | null; checkIn: CheckIn | null };
}> = gql(OPERATIONS.DateSafety.text);
const SET_CONTACT = gql(OPERATIONS.SetTrustedContact.text);
const REMOVE_CONTACT = gql(OPERATIONS.RemoveTrustedContact.text);
const START = gql(OPERATIONS.StartCheckIn.text);
const SAFE = gql(OPERATIONS.CheckInSafe.text);
const CANCEL = gql(OPERATIONS.CancelCheckIn.text);

/** How long until the member expects to be back, in minutes. 15 minutes to 24 hours is allowed. */
export const CHECK_IN_CHOICES = [
  { minutes: 30, label: 'In 30 minutes' },
  { minutes: 60, label: 'In 1 hour' },
  { minutes: 120, label: 'In 2 hours' },
  { minutes: 180, label: 'In 3 hours' },
  { minutes: 240, label: 'In 4 hours' },
  { minutes: 360, label: 'In 6 hours' },
  { minutes: 720, label: 'In 12 hours' },
] as const;

export const PLANS_MAX = 500;

const TIPS = [
  'Meet somewhere public and busy, and get there and home on your own.',
  'Tell someone you trust where you are going, or start a check-in below.',
  'Keep your phone charged, and keep your drink with you.',
  'You decide what you share about yourself, and when. Nobody is owed your private details.',
  "If something feels wrong, leave. You don't need a reason.",
  'If you are in danger, call the police on 10111, or 112 from a mobile phone.',
];

const muted = { color: 'var(--color-text-muted)' };
const fieldStyle = {
  backgroundColor: 'var(--color-bg-muted)',
  borderColor: 'var(--color-border-strong)',
  color: 'var(--color-text)',
};
const alertStyle = { backgroundColor: 'var(--color-bg-muted)' };

export function DateSafety() {
  const id = useId();
  const { data, loading, error, refetch } = useQuery(DATE_SAFETY, { fetchPolicy: 'network-only' });
  const contact = data?.dateSafety.trustedContact ?? null;
  const checkIn = data?.dateSafety.checkIn ?? null;

  return (
    <div className="space-y-10">
      <section aria-labelledby={`${id}-tips`} className="space-y-3">
        <h2 id={`${id}-tips`} className="text-lg font-semibold">
          Before you meet
        </h2>
        <ul className="list-disc space-y-1 pl-5" style={muted}>
          {TIPS.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      </section>

      {loading && !data && <p style={muted}>Loading…</p>}
      {error && !data && (
        <p role="alert" className="rounded-lg px-4 py-3 text-sm" style={alertStyle}>
          {messageOf(error)}
        </p>
      )}
      {data && (
        <>
          <TrustedContactSection
            headingId={`${id}-contact`}
            contact={contact}
            onChange={() => void refetch()}
          />
          <CheckInSection
            headingId={`${id}-check-in`}
            contact={contact}
            checkIn={checkIn}
            onChange={() => void refetch()}
          />
        </>
      )}
    </div>
  );
}

function TrustedContactSection({
  headingId,
  contact,
  onChange,
}: {
  headingId: string;
  contact: Contact | null;
  onChange: () => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [yourName, setYourName] = useState('');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<string | undefined>();
  const [setContact, { loading: saving }] = useMutation(SET_CONTACT);
  const [removeContact, { loading: removing }] = useMutation(REMOVE_CONTACT);
  const showForm = contact === null || editing;

  const save = async () => {
    setFailure(undefined);
    try {
      await setContact({ variables: { input: { name, email, yourName } } });
      setStatus(`We've emailed ${name} to ask if they agree.`);
      setEditing(false);
      setEmail('');
      onChange();
    } catch (err) {
      setFailure(
        codeOf(err) === 'BAD_USER_INPUT'
          ? 'Check the name and email address and try again.'
          : messageOf(err),
      );
    }
  };

  const remove = async () => {
    setFailure(undefined);
    try {
      await removeContact();
      setStatus('Your safety contact was removed.');
      onChange();
    } catch (err) {
      setFailure(messageOf(err));
    }
  };

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-lg font-semibold">
        Your safety contact
      </h2>
      {contact && !editing && (
        <>
          <p>
            {contact.confirmed
              ? `${contact.name} (${contact.emailHint}) has agreed to be your safety contact.`
              : `We've asked ${contact.name} (${contact.emailHint}). Check-ins can start once they agree.`}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="secondary"
              onClick={() => {
                setName(contact.name);
                setEditing(true);
              }}
            >
              Change contact
            </Button>
            <Button
              variant="ghost"
              isLoading={removing}
              disabled={removing}
              onClick={() => void remove()}
            >
              Remove contact
            </Button>
          </div>
        </>
      )}
      {showForm && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <p style={muted}>
            Choose someone you trust. We&apos;ll email them from &quot;Safety check-in&quot; to ask
            if they agree. Our emails never name this app.
          </p>
          <Field id={`${id}-name`} label="Their name">
            <input
              id={`${id}-name`}
              type="text"
              autoComplete="off"
              maxLength={60}
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              className="w-full rounded-lg border px-4 py-3 text-base focus:outline-none"
              style={fieldStyle}
            />
          </Field>
          <Field id={`${id}-email`} label="Their email address">
            <input
              id={`${id}-email`}
              type="email"
              autoComplete="off"
              maxLength={254}
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              className="w-full rounded-lg border px-4 py-3 text-base focus:outline-none"
              style={fieldStyle}
            />
          </Field>
          <Field
            id={`${id}-your-name`}
            label="Your name, as they know you"
            hint="We use it in the emails, so they know who it's about."
          >
            <input
              id={`${id}-your-name`}
              type="text"
              autoComplete="off"
              maxLength={60}
              required
              aria-describedby={`${id}-your-name-hint`}
              value={yourName}
              onChange={(e) => {
                setYourName(e.target.value);
              }}
              className="w-full rounded-lg border px-4 py-3 text-base focus:outline-none"
              style={fieldStyle}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" isLoading={saving} disabled={saving}>
              Ask them
            </Button>
            {editing && (
              <Button
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                }}
              >
                Keep current contact
              </Button>
            )}
          </div>
        </form>
      )}
      <p aria-live="polite" className="text-sm">
        {status}
      </p>
      {failure && (
        <p role="alert" className="rounded-lg px-4 py-3 text-sm" style={alertStyle}>
          {failure}
        </p>
      )}
    </section>
  );
}

function CheckInSection({
  headingId,
  contact,
  checkIn,
  onChange,
}: {
  headingId: string;
  contact: Contact | null;
  checkIn: CheckIn | null;
  onChange: () => void;
}) {
  const id = useId();
  const [minutes, setMinutes] = useState<number>(120);
  const [plans, setPlans] = useState('');
  const [share, setShare] = useState(false);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<string | undefined>();
  const [now, setNow] = useState(() => new Date());
  const [start, { loading: starting }] = useMutation(START);
  const [safe, { loading: marking }] = useMutation(SAFE);
  const [cancel, { loading: cancelling }] = useMutation(CANCEL);

  useEffect(() => {
    if (!checkIn) return;
    const timer = setInterval(() => {
      setNow(new Date());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, [checkIn]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setFailure(undefined);
    try {
      await action();
      // The clock was last read when the page opened; read it again so a new check-in shows
      // the time left from now, not from then.
      setNow(new Date());
      setStatus(done);
      onChange();
    } catch (err) {
      setFailure(messageOf(err));
      onChange();
    }
  };

  const ready = contact?.confirmed === true;
  const dueAt = checkIn ? new Date(checkIn.dueAt) : undefined;
  const passed = dueAt !== undefined && dueAt.getTime() <= now.getTime();

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-lg font-semibold">
        Check-in
      </h2>
      <p style={muted}>
        Going on a date? Tell us when you expect to be home. If you don&apos;t check in by then,
        we&apos;ll email your safety contact once, with any plans you wrote here.
      </p>

      {!checkIn && !ready && (
        <p>
          {contact
            ? `You can start a check-in once ${contact.name} agrees.`
            : 'Add a safety contact above to start a check-in.'}
        </p>
      )}

      {!checkIn && ready && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const due = new Date(Date.now() + minutes * 60_000);
            void run(
              () =>
                start({
                  variables: {
                    input: {
                      dueAt: due.toISOString(),
                      plans: plans.trim() === '' ? null : plans.trim(),
                      sharePlansNow: share,
                    },
                  },
                }),
              share
                ? `Check-in started. We've sent your plans to ${contact.name}.`
                : 'Check-in started.',
            );
          }}
        >
          <Field id={`${id}-when`} label="When should we expect you to check in?">
            <select
              id={`${id}-when`}
              value={minutes}
              onChange={(e) => {
                setMinutes(Number(e.target.value));
              }}
              className="w-full rounded-lg border px-4 py-3 text-base focus:outline-none"
              style={fieldStyle}
            >
              {CHECK_IN_CHOICES.map((choice) => (
                <option key={choice.minutes} value={choice.minutes}>
                  {choice.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            id={`${id}-plans`}
            label="Your plans (optional)"
            hint={`Where you're going and who you're meeting. Up to ${String(PLANS_MAX)} characters.`}
          >
            <textarea
              id={`${id}-plans`}
              rows={3}
              maxLength={PLANS_MAX}
              aria-describedby={`${id}-plans-hint`}
              value={plans}
              onChange={(e) => {
                setPlans(e.target.value);
              }}
              className="w-full rounded-lg border px-4 py-3 text-base focus:outline-none"
              style={fieldStyle}
            />
          </Field>
          <label htmlFor={`${id}-share`} className="touch-target flex items-center gap-3">
            <input
              id={`${id}-share`}
              type="checkbox"
              checked={share}
              onChange={(e) => {
                setShare(e.target.checked);
              }}
              className="h-5 w-5"
            />
            <span>Send my plans to {contact.name} now</span>
          </label>
          <Button type="submit" isLoading={starting} disabled={starting}>
            Start check-in
          </Button>
        </form>
      )}

      {checkIn && dueAt && (
        <div className="space-y-3">
          <p className="text-xl font-semibold">
            Check in by {formatDue(dueAt, now)}
            <span className="block text-base font-normal" style={muted}>
              {timeLeft(dueAt, now)}
            </span>
          </p>
          {checkIn.alertedAt && (
            <p role="status" className="rounded-lg px-4 py-3 text-sm" style={alertStyle}>
              {contact
                ? `We emailed ${contact.name} because the time passed. Let them know you're safe.`
                : 'The time has passed. Let us know you are safe.'}
            </p>
          )}
          {checkIn.plans && <p style={muted}>Your plans: {checkIn.plans}</p>}
          <div className="flex flex-wrap gap-3">
            <Button
              isLoading={marking}
              disabled={marking}
              onClick={() =>
                void run(
                  () => safe(),
                  checkIn.alertedAt
                    ? "Thanks for checking in. We've told your contact you're safe."
                    : 'Thanks for checking in.',
                )
              }
            >
              I&apos;m safe
            </Button>
            {!passed && !checkIn.alertedAt && (
              <Button
                variant="ghost"
                isLoading={cancelling}
                disabled={cancelling}
                onClick={() => void run(() => cancel(), 'Check-in cancelled.')}
              >
                Cancel check-in
              </Button>
            )}
          </div>
        </div>
      )}

      <p aria-live="polite" className="text-sm">
        {status}
      </p>
      {failure && (
        <p role="alert" className="rounded-lg px-4 py-3 text-sm" style={alertStyle}>
          {failure}
        </p>
      )}
    </section>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-xs" style={muted}>
          {hint}
        </p>
      )}
    </div>
  );
}
