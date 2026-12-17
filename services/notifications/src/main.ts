import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { createAppModule } from './app.module.js';
import { notificationsConfig } from './config.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
// The gRPC API for registering devices comes with the gateway work (TASKS M6.1).
await bootstrapService({ module: createAppModule(), extraConfig: notificationsConfig });
