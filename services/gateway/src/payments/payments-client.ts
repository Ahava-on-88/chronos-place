import { fileURLToPath } from 'node:url';
import type { ChannelCredentials } from '@grpc/grpc-js';
import { GrpcServiceClient } from '../grpc/service-client.js';

export const PAYMENTS_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/payments/v1/payments.proto'),
);

/** gRPC client for chronos.payments.v1.PaymentsService: a member's plan (M6.3). */
export class PaymentsClient extends GrpcServiceClient {
  constructor(options: { address: string; timeoutMs?: number; credentials?: ChannelCredentials }) {
    super({
      ...options,
      protoPath: PAYMENTS_PROTO,
      service: 'chronos.payments.v1.PaymentsService',
    });
  }
}
