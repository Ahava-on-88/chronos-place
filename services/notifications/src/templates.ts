/**
 * Every notification Chronos Place can send (spec 9, CLAUDE.md rule 3). The text is fixed and
 * generic: no names, no message content, no profile details and nothing about health. Templates
 * take no parameters, so nothing about a member can ever be put into one.
 *
 * The title is the short neutral name on purpose (the privacy harness's approved texts): a lock screen should not hint at what the app is
 * for. Adding a template needs a privacy review.
 */
export const TEMPLATES = {
  new_match: { title: 'Chronos', body: 'You have a new match' },
  new_message: { title: 'Chronos', body: 'You have a new message' },
} as const;

export type TemplateKey = keyof typeof TEMPLATES;
export type Template = (typeof TEMPLATES)[TemplateKey];
