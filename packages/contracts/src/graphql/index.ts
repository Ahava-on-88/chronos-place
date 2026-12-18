import { fileURLToPath } from 'node:url';

/**
 * Absolute path to the client API schema (SDL), for the gateway to load. Resolved through the
 * package's own export, so it is correct from the source and from the built package alike.
 */
export const schemaPath = fileURLToPath(
  import.meta.resolve('@chronos/contracts/graphql/schema.graphql'),
);

/**
 * Mutations callable without a session. Everything else requires authentication
 * (M1.3: "unauthenticated access blocked except OTP mutations").
 */
export const PUBLIC_MUTATIONS = [
  'requestOtp',
  'verifyOtp',
  'refreshSession',
  // A trusted contact agrees through an emailed link and needn't be a member (ADR-0034).
  'confirmTrustedContact',
] as const;

/**
 * Root fields a signed-in member may use before onboarding is finished (status PENDING_ONBOARDING):
 * the onboarding steps themselves (ADR-0020: consents, then date of birth), session handling, and
 * downloading their data or deleting the account (ADR-0025).
 */
export const ONBOARDING_FIELDS = [
  'account',
  'consents',
  'currentPolicies',
  'recordConsent',
  'setDateOfBirth',
  'signOut',
  // A member's rights don't wait for onboarding (approved 2026-11-26, ADR-0025).
  'myDataExport',
  'requestAccountDeletionCode',
  'deleteAccount',
  ...PUBLIC_MUTATIONS,
] as const;

/**
 * Root fields that need a passed selfie liveness check (ADR-0022, M1.4 AC: messaging blocked until
 * verified): every chat field (M4.2, ADR-0029). The gateway refuses them with
 * VERIFICATION_REQUIRED until the account is verified.
 */
export const VERIFIED_FIELDS: readonly string[] = [
  'chatEnvelopes',
  'publishChatKeys',
  'claimChatKeys',
  'sendChatEnvelope',
  'ackChatEnvelopes',
  'chatWaiting',
  'createChatAttachmentUpload',
  'chatAttachmentLink',
];
