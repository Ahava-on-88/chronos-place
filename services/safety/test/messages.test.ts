import { describe, expect, it } from 'vitest';
import { emailHint } from '../src/contact-hint.js';
import {
  alertEmail,
  allClearEmail,
  formatTime,
  invitationEmail,
  plansEmail,
  SENDER_NAME,
} from '../src/email/messages.js';

/**
 * Words an email to a trusted contact must never contain: the app's name (decision 2026-12-18, it
 * hints at health) and anything about health or conditions (CLAUDE.md rule 3).
 */
const FORBIDDEN =
  /chronos|dating|hiv|aids|diabet|cancer|epilep|lupus|autoimmune|chronic|condition|diagnos|health|medic|clinic|illness|status|positive|treatment/i;

const emails = [
  invitationEmail({
    to: 'contact@example.test',
    contactName: 'Lerato',
    memberName: 'Sam',
    link: 'http://localhost:3000/safety/confirm#token',
  }),
  plansEmail({
    to: 'contact@example.test',
    memberName: 'Sam',
    dueAt: 'Friday 19 December at 21:30',
  }),
  alertEmail({
    to: 'contact@example.test',
    memberName: 'Sam',
    dueAt: 'Friday 19 December at 21:30',
  }),
  allClearEmail({ to: 'contact@example.test', memberName: 'Sam' }),
];

describe('emails to trusted contacts', () => {
  it('come from "Safety check-in" and say so in every subject', () => {
    expect(SENDER_NAME).toBe('Safety check-in');
    for (const email of emails) expect(email.subject.startsWith('Safety check-in: ')).toBe(true);
  });

  it('never name the app or mention health', () => {
    for (const email of emails) {
      expect(email.subject).not.toMatch(FORBIDDEN);
      expect(email.text.replace('http://localhost:3000/safety/confirm#token', '')).not.toMatch(
        FORBIDDEN,
      );
    }
  });

  it('let a stranger opt out by doing nothing', () => {
    expect(emails[0]?.text).toContain("If you don't know Sam");
  });
});

describe('check-in emails', () => {
  it('tell the contact what to do when a check-in is missed', () => {
    const alert = alertEmail({
      to: 'contact@example.test',
      memberName: 'Sam',
      dueAt: 'Friday 19 December at 21:30',
      details: 'Dinner in Melville',
    });
    expect(alert.text).toContain('Friday 19 December at 21:30');
    expect(alert.text).toContain('Dinner in Melville');
    expect(alert.text).toContain('10111');
    expect(alert.text).toContain('112');
  });

  it('give the time in the configured zone, on a 24-hour clock', () => {
    expect(formatTime(new Date('2026-12-19T19:30:00Z'), 'Africa/Johannesburg')).toBe(
      'Saturday 19 December at 21:30',
    );
  });
});

describe('emailHint', () => {
  it('keeps the first letter and the domain', () => {
    expect(emailHint('thandi@example.com')).toBe('t***@example.com');
    expect(emailHint('a@b.co')).toBe('a***@b.co');
    expect(emailHint('nonsense')).toBe('***');
  });
});
