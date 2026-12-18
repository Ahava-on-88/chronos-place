import type { Logger } from '@chronos/logger';
import { ReadinessRegistry, SERVICE_CONFIG, SERVICE_LOGGER } from '@chronos/service-kit';
import { Inject, Module, type OnModuleDestroy, type Type } from '@nestjs/common';
import {
  createSafetyRuntime,
  type RuntimeOverrides,
  SAFETY_RUNTIME,
  type SafetyConfig,
  type SafetyRuntime,
} from './runtime.js';
import { SafetyController } from './safety.controller.js';

/** Root module of the safety service (TASKS M5.7). */
export function createAppModule(overrides: RuntimeOverrides = {}): Type {
  @Module({
    controllers: [SafetyController],
    providers: [
      {
        provide: SAFETY_RUNTIME,
        inject: [SERVICE_CONFIG, ReadinessRegistry, SERVICE_LOGGER],
        useFactory: (config: SafetyConfig, readiness: ReadinessRegistry, logger: Logger) =>
          createSafetyRuntime(config, readiness, logger, overrides),
      },
    ],
  })
  class AppModule implements OnModuleDestroy {
    readonly #runtime: SafetyRuntime;

    constructor(@Inject(SAFETY_RUNTIME) runtime: SafetyRuntime) {
      this.#runtime = runtime;
    }

    async onModuleDestroy(): Promise<void> {
      await this.#runtime.close();
    }
  }
  return AppModule;
}
