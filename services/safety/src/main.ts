import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { SAFETY_ALLOW_LIST } from './allow-list.js';
import { createAppModule } from './app.module.js';
import { safetyConfig } from './config.js';
import { SAFETY_PACKAGE, SAFETY_PROTO } from './proto.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
await bootstrapService({
  module: createAppModule(),
  extraConfig: safetyConfig,
  grpc: { packageName: SAFETY_PACKAGE, protoPath: SAFETY_PROTO },
  allowList: SAFETY_ALLOW_LIST,
});
