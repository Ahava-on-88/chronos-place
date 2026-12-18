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
  // Health card in chat (M4.4), approved 2026-12-01. The chat line is a pointer; the card is read
  // through the Disclosure Service.
  shareCard: 'Share my health card',
  shareConfirm: (name: string) =>
    `Share your health card with ${name}? You can stop sharing at any time.`,
  scopeFull: 'Everything on my health card',
  scopeConditions: 'Only my conditions',
  share: 'Share',
  youShared: (name: string) => `You shared your health card with ${name}.`,
  theyShared: (name: string) => `${name} shared their health card with you.`,
  viewCard: 'View health card',
  theyStopped: (name: string) => `${name} stopped sharing their health card.`,
  cardUnavailable: "This health card isn't available.",
  stopSharing: 'Stop sharing',
  stopConfirm: (name: string) =>
    `Stop sharing your health card with ${name}? They won't be able to see it any more.`,
  close: 'Close',
  // Reports (M4.5), approved 2026-12-01. What's chosen is sealed on the device (ADR-0031).
  report: 'Report',
  reportTitle: (name: string) => `Report ${name}`,
  reportWhat: "What's happening?",
  categories: {
    SCAM: 'Scam or asking for money',
    HARASSMENT: 'Harassment or abuse',
    OUTING_THREAT: 'Threatening to share my health information',
    FAKE: 'Fake profile',
    UNDERAGE: 'May be under 18',
    OTHER: 'Something else',
  },
  reportMessages:
    'Choose messages to send with your report (optional, up to 20). Only our safety team can read them.',
  reportNote: 'Anything else we should know? (optional)',
  alsoBlock: (name: string) => `Also block ${name}`,
  sendReport: 'Send report',
  reportDone:
    "Thanks for telling us. Our safety team will look at this. If you're in danger, contact the police on 10111.",
  // Photos and voice notes (M4.3 media, ADR-0032), approved 2026-12-01.
  addPhoto: 'Add a photo',
  recordVoice: 'Record a voice note',
  recording: (clock: string) => `Recording… ${clock}`,
  stop: 'Stop',
  discard: 'Discard',
  photoFrom: (name: string) => `Photo from ${name}`,
  yourPhoto: 'Your photo',
  voiceFrom: (name: string, clock: string) => `Voice note from ${name}, ${clock}`,
  yourVoice: (clock: string) => `Your voice note, ${clock}`,
  photoTooBig: 'Photos can be up to 10 MB.',
  microphoneBlocked: 'Allow microphone access in your browser to record a voice note.',
  photoFailed: "This photo couldn't be loaded.",
  voiceFailed: "This voice note couldn't be loaded.",
  photoGone: 'This photo is no longer available.',
  voiceGone: 'This voice note is no longer available.',
  /** The tab title while messages are waiting: a count only, never who or what. */
  title: (count: number, base: string) => (count > 0 ? `(${String(count)}) New message` : base),
  // Reporting after a match ends (ADR-0031 i), approved 2026-12-03. Never who ended it or why.
  pastMatches: 'Past matches',
  matchEnded: 'This match has ended.',
  endedReport: (name: string) => `This match has ended. You can still report ${name}.`,
} as const;

/**
 * In-chat safety checks (M5.4). PROPOSED 2026-12-15, waiting for product approval: wording may
 * change before launch. Gentle, never accusing the match, and never naming any condition.
 */
export const SAFETY_COPY = {
  warnings: {
    money:
      "This message mentions money. Never send money, airtime or vouchers to someone you haven't met in person.",
    offPlatform:
      'This message asks to move off Chronos Place. Staying here keeps your chats encrypted and lets us help if something goes wrong.',
    crypto:
      'This message mentions crypto or investments. Offers of easy returns are a common scam.',
  },
  reportThis: 'Report this message',
  unkindTitle: 'This might come across as hurtful.',
  unkindConfirm: 'Send anyway?',
  sendAnyway: 'Send anyway',
  distressTitle: "You don't have to go through this alone.",
  distressBody: 'Free, confidential support is there any time. Nobody else is told you saw this.',
  dismiss: 'Close',
} as const;

/** Member message filters (M5.6). PROPOSED 2026-12-15, waiting for product approval. */
export const FILTER_COPY = {
  open: 'Hidden words',
  title: 'Hide messages with these words',
  help: 'Separate words or phrases with commas. Messages that contain them are hidden until you choose to see them. Your list stays in this browser only.',
  save: 'Save',
  hidden: 'Hidden because it contains a word you chose.',
  show: 'Show message',
} as const;
