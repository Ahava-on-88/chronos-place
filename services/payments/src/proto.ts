import { fileURLToPath } from 'node:url';

export const PAYMENTS_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/payments/v1/payments.proto'),
);
export const PAYMENTS_PACKAGE = 'chronos.payments.v1';
