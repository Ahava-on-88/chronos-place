import type { AllowList } from '@chronos/service-kit';

/** Who may call each moderation method (M2.5), by mTLS identity. Anything not listed is refused. */
export const MODERATION_ALLOW_LIST: AllowList = {
  service: 'chronos.moderation.v1.ModerationService',
  methods: {
    SubmitReport: ['gateway'],
    ListQueue: ['admin'],
    ClaimReport: ['admin'],
    ResolveReport: ['admin'],
  },
};
