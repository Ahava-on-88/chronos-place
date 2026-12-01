import { fileURLToPath } from 'node:url';
import type { ChannelCredentials } from '@grpc/grpc-js';
import { GrpcServiceClient } from '../grpc/service-client.js';

export const MODERATION_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/moderation/v1/moderation.proto'),
);

/** gRPC client for chronos.moderation.v1.ModerationService: report intake (M4.5, ADR-0031). */
export class ModerationClient extends GrpcServiceClient {
  constructor(options: { address: string; timeoutMs?: number; credentials?: ChannelCredentials }) {
    super({
      ...options,
      protoPath: MODERATION_PROTO,
      service: 'chronos.moderation.v1.ModerationService',
    });
  }
}
