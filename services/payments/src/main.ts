import 'reflect-metadata';
import { bootstrapService } from '@chronos/service-kit';
import { createAppModule } from './app.module.js';
import { paymentsConfig } from './config.js';

// Validated config, probes, request ids, safe errors, graceful shutdown and telemetry come from the kit.
// The gRPC API the gateway reads entitlements through comes with tier limits (TASKS M6.3).
await bootstrapService({ module: createAppModule(), extraConfig: paymentsConfig });
