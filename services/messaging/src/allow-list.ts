import type { AllowList } from '@chronos/service-kit';

/**
 * Who may call each messaging method (M2.5), identified by mTLS certificate. Anything not listed is
 * refused. Kept in step with the contract's `Caller` comments by test/allow-list.test.ts.
 */
export const MESSAGING_ALLOW_LIST: AllowList = {
  service: 'chronos.messaging.v1.MessagingService',
  methods: {
    PublishKeys: ['gateway'],
    ClaimKeyBundle: ['gateway'],
    SendEnvelope: ['gateway'],
    ListEnvelopes: ['gateway'],
    AckEnvelopes: ['gateway'],
    CreateAttachmentUpload: ['gateway'],
    GetAttachmentLink: ['gateway'],
  },
};
