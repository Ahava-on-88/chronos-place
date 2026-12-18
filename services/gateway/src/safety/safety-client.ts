import { fileURLToPath } from 'node:url';
import type { ChannelCredentials } from '@grpc/grpc-js';
import { GrpcServiceClient } from '../grpc/service-client.js';

export const SAFETY_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/safety/v1/safety.proto'),
);

/** gRPC client for chronos.safety.v1.SafetyService: date safety (M5.7). */
export class SafetyClient extends GrpcServiceClient {
  constructor(options: { address: string; timeoutMs?: number; credentials?: ChannelCredentials }) {
    super({
      ...options,
      protoPath: SAFETY_PROTO,
      service: 'chronos.safety.v1.SafetyService',
    });
  }
}
