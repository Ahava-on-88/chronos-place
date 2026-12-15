import type { AllowList } from '@chronos/service-kit';

/** Who may call each payments method (M2.5), by mTLS identity. Anything not listed is refused. */
export const PAYMENTS_ALLOW_LIST: AllowList = {
  service: 'chronos.payments.v1.PaymentsService',
  methods: {
    GetEntitlement: ['gateway'],
  },
};
