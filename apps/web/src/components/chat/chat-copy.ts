/**
 * Chat wording (M4.3). Approved 2026-12-01 (history notice, sign-out confirmation and security
 * notice approved first; the screen texts with them). Change only with product approval.
 * Messages never appear in the tab title or anywhere outside the chat: only "New message".
 */
export const CHAT_COPY = {
  message: 'Message',
  header: (name: string) => `Chat with ${name}`,
  empty: (name: string) =>
    `Say hello to ${name}. Messages are encrypted, so only the two of you can read them.`,
  composerLabel: (name: string) => `Message ${name}`,
  send: 'Send',
  sending: 'Sending…',
  failed: 'Not sent.',
  tryAgain: 'Try again',
  unreadable: "This message couldn't be opened.",
  unsupported: 'This message needs a newer version of Chronos Place. Refresh the page to see it.',
  gone: 'This chat is no longer available.',
  verifyFirst: 'Verify your profile with a selfie to start chatting.',
  unavailable: "Chat isn't available right now. Try again in a moment.",
  tooLong: 'Messages can be up to 4,000 characters.',
  securityChanged: (name: string) =>
    `${name}'s chat security changed, usually because they signed in on another browser. Messages they hadn't received yet may not arrive.`,
  history:
    "Your messages are kept only in this browser, encrypted. If you sign out, clear this browser's data or use another browser, past messages can't be brought back. Avoid chatting on a shared or public computer.",
  signOut: 'Sign out',
  signOutConfirm:
    "Signing out removes your messages from this browser. They can't be brought back. Sign out anyway?",
  cancel: 'Cancel',
  /** The tab title while messages are waiting: a count only, never who or what. */
  title: (count: number, base: string) => (count > 0 ? `(${String(count)}) New message` : base),
} as const;
