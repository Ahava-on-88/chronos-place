import type { Logger } from '@chronos/logger';
import { ReadinessRegistry, SERVICE_CONFIG, SERVICE_LOGGER } from '@chronos/service-kit';
import { Inject, Module, type OnModuleDestroy, type Type } from '@nestjs/common';
import { MODERATION_RUNTIME, ModerationController } from './moderation.controller.js';
import {
  createModerationRuntime,
  type ModerationConfig,
  type ModerationRuntime,
  type RuntimeOverrides,
} from './runtime.js';

/** Root module of the moderation service (TASKS M4.5, ADR-0031). */
export function createAppModule(overrides: RuntimeOverrides = {}): Type {
  @Module({
    controllers: [ModerationController],
    providers: [
      {
        provide: MODERATION_RUNTIME,
        inject: [SERVICE_CONFIG, ReadinessRegistry, SERVICE_LOGGER],
        useFactory: (config: ModerationConfig, readiness: ReadinessRegistry, logger: Logger) =>
          createModerationRuntime(config, readiness, logger, overrides),
      },
    ],
  })
  class AppModule implements OnModuleDestroy {
    readonly #runtime: ModerationRuntime;

    constructor(@Inject(MODERATION_RUNTIME) runtime: ModerationRuntime) {
      this.#runtime = runtime;
    }

    async onModuleDestroy(): Promise<void> {
      await this.#runtime.close();
    }
  }
  return AppModule;
}
