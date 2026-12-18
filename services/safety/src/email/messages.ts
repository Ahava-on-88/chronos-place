import type { Email } from './sender.js';

/**
 * Every email a trusted contact can get (TASKS M5.7). Decision 2026-12-18: they come from "Safety
 * check-in" and never name the app, because the app's name alone could tell the contact something
 * about the member's health. They never mention a condition either. The only details in them are
 * names the member typed and, later, the plans the member chose to share.
 *
 * Changing the wording needs a privacy review (test/messages.test.ts checks the rules).
 */
export const SENDER_NAME = 'Safety check-in';

export function invitationEmail(input: {
  to: string;
  contactName: string;
  memberName: string;
  link: string;
}): Email {
  return {
    to: input.to,
    subject: `Safety check-in: ${input.memberName} would like you as their safety contact`,
    text: [
      `Hi ${input.contactName},`,
      '',
      `${input.memberName} would like you to be their safety contact. Before meeting someone, they can set a time to check in. If they don't check in by then, we'll email you so you can try to reach them.`,
      '',
      'To agree, open this link within 7 days:',
      input.link,
      '',
      `If you don't know ${input.memberName} or would rather not do this, you can ignore this email. You won't hear from us again.`,
    ].join('\n'),
  };
}

/** "Friday 19 December at 21:30" in the configured zone: no year, no seconds, 24-hour clock. */
export function formatTime(at: Date, timeZone: string): string {
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { timeZone, ...options }).format(at);
  return `${part({ weekday: 'long', day: 'numeric', month: 'long' })} at ${part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
}

interface CheckInEmail {
  to: string;
  memberName: string;
  dueAt: string;
  details?: string;
}

const plans = (details: string | undefined) =>
  details ? ['Plans they shared:', details] : ["They didn't share any plans."];

/** Share-my-date: the plans, sent when the member starts the check-in, if they choose. */
export function plansEmail(input: CheckInEmail): Email {
  return {
    to: input.to,
    subject: `Safety check-in: ${input.memberName} shared their plans`,
    text: [
      `${input.memberName} is meeting someone and asked us to let you know.`,
      '',
      ...plans(input.details),
      '',
      `They plan to check in by ${input.dueAt}. If they don't, we'll email you again.`,
    ].join('\n'),
  };
}

/** The alert for a missed check-in (TASKS M5.7 acceptance criterion). */
export function alertEmail(input: CheckInEmail): Email {
  return {
    to: input.to,
    subject: `Safety check-in: ${input.memberName} hasn't checked in`,
    text: [
      `${input.memberName} planned to check in by ${input.dueAt} after meeting someone, and hasn't yet.`,
      '',
      ...plans(input.details),
      '',
      'Please try to reach them. If you think they are in danger, call the police on 10111, or 112 from a mobile phone.',
      '',
      "We'll email you again when they check in.",
    ].join('\n'),
  };
}

/** Sent when a member checks in after their contact was alerted. */
export function allClearEmail(input: { to: string; memberName: string }): Email {
  return {
    to: input.to,
    subject: `Safety check-in: ${input.memberName} is safe`,
    text: `${input.memberName} has checked in and says they're safe. Thank you for looking out for them.`,
  };
}
