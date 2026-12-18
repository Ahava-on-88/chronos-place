import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { PAYMENTS_ALLOW_LIST } from './allow-list.js';
import { createAppModule } from './app.module.js';
import { paymentsConfig } from './config.js';
import { PAYMENTS_PACKAGE, PAYMENTS_PROTO } from './proto.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
await bootstrapService({
  module: createAppModule(),
  extraConfig: paymentsConfig,
  grpc: { packageName: PAYMENTS_PACKAGE, protoPath: PAYMENTS_PROTO },
  allowList: PAYMENTS_ALLOW_LIST,
});
