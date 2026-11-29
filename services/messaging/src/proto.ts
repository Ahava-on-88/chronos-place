import { fileURLToPath } from 'node:url';

export const MESSAGING_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/messaging/v1/messaging.proto'),
);
export const MESSAGING_PACKAGE = 'chronos.messaging.v1';
