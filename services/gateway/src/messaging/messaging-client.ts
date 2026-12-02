import { fileURLToPath } from 'node:url';
import type { ChannelCredentials } from '@grpc/grpc-js';
import { GrpcServiceClient } from '../grpc/service-client.js';

export const MESSAGING_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/messaging/v1/messaging.proto'),
);

/**
 * gRPC client for chronos.messaging.v1.MessagingService: public chat keys and ciphertext only
 * (M4.2, ADR-0029). The gateway never sees what members write.
 */
export class MessagingClient extends GrpcServiceClient {
  constructor(options: { address: string; timeoutMs?: number; credentials?: ChannelCredentials }) {
    super({
      ...options,
      protoPath: MESSAGING_PROTO,
      service: 'chronos.messaging.v1.MessagingService',
    });
  }
}
