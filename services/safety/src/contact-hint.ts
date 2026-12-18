/**
 * "thandi@example.com" becomes "t***@example.com": enough for the member to recognise the address,
 * not enough to read it off a screen.
 */
export function emailHint(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}
