import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { MODERATION_ALLOW_LIST } from './allow-list.js';
import { createAppModule } from './app.module.js';
import { moderationConfig } from './config.js';
import { MODERATION_PACKAGE, MODERATION_PROTO } from './proto.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
await bootstrapService({
  module: createAppModule(),
  extraConfig: moderationConfig,
  grpc: { packageName: MODERATION_PACKAGE, protoPath: MODERATION_PROTO },
  allowList: MODERATION_ALLOW_LIST,
});
