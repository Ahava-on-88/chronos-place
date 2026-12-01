import { fileURLToPath } from 'node:url';

export const MODERATION_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/moderation/v1/moderation.proto'),
);
export const MODERATION_PACKAGE = 'chronos.moderation.v1';
