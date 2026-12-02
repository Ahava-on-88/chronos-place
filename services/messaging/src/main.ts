import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { MESSAGING_ALLOW_LIST } from './allow-list.js';
import { createAppModule } from './app.module.js';
import { messagingConfig } from './config.js';
import { MESSAGING_PACKAGE, MESSAGING_PROTO } from './proto.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
await bootstrapService({
  module: createAppModule(),
  extraConfig: messagingConfig,
  grpc: { packageName: MESSAGING_PACKAGE, protoPath: MESSAGING_PROTO },
  allowList: MESSAGING_ALLOW_LIST,
});
