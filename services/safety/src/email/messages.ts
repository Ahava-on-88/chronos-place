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
