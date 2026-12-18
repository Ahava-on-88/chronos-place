import type { AllowList } from '@chronos/service-kit';

/** Who may call each safety method (M2.5), by mTLS identity. Anything not listed is refused. */
export const SAFETY_ALLOW_LIST: AllowList = {
  service: 'chronos.safety.v1.SafetyService',
  methods: {
    GetSafety: ['gateway'],
    SetTrustedContact: ['gateway'],
    ConfirmTrustedContact: ['gateway'],
    RemoveTrustedContact: ['gateway'],
    StartCheckIn: ['gateway'],
    CheckInSafe: ['gateway'],
    CancelCheckIn: ['gateway'],
  },
};
