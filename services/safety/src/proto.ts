import { fileURLToPath } from 'node:url';

export const SAFETY_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/safety/v1/safety.proto'),
);
export const SAFETY_PACKAGE = 'chronos.safety.v1';
