import type { Logger } from '@chronos/logger';
import { ReadinessRegistry, SERVICE_CONFIG, SERVICE_LOGGER } from '@chronos/service-kit';
import { Inject, Module, type OnModuleDestroy, type Type } from '@nestjs/common';
import { MESSAGING_RUNTIME, MessagingController } from './messaging.controller.js';
import {
  createMessagingRuntime,
  type MessagingConfig,
  type MessagingRuntime,
  type RuntimeOverrides,
} from './runtime.js';

/** Root module of the messaging service (TASKS M4.2, ADR-0029). */
export function createAppModule(overrides: RuntimeOverrides = {}): Type {
  @Module({
    controllers: [MessagingController],
    providers: [
      {
        provide: MESSAGING_RUNTIME,
        inject: [SERVICE_CONFIG, ReadinessRegistry, SERVICE_LOGGER],
        useFactory: (config: MessagingConfig, readiness: ReadinessRegistry, logger: Logger) =>
          createMessagingRuntime(config, readiness, logger, overrides),
      },
    ],
  })
  class AppModule implements OnModuleDestroy {
    readonly #runtime: MessagingRuntime;

    constructor(@Inject(MESSAGING_RUNTIME) runtime: MessagingRuntime) {
      this.#runtime = runtime;
    }

    async onModuleDestroy(): Promise<void> {
      await this.#runtime.close();
    }
  }
  return AppModule;
}
