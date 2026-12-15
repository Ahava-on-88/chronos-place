import type { Logger } from '@chronos/logger';
import { ReadinessRegistry, SERVICE_CONFIG, SERVICE_LOGGER } from '@chronos/service-kit';
import { Inject, Module, type OnModuleDestroy, type Type } from '@nestjs/common';
import {
  createPaymentsRuntime,
  type PaymentsConfig,
  type PaymentsRuntime,
  type RuntimeOverrides,
} from './runtime.js';
import { PaymentsController } from './payments.controller.js';
import { PAYMENTS_RUNTIME, WebhookController } from './webhook.controller.js';

/** Root module of the payments service (TASKS M6.2, M6.3). */
export function createAppModule(overrides: RuntimeOverrides = {}): Type {
  @Module({
    controllers: [WebhookController, PaymentsController],
    providers: [
      {
        provide: PAYMENTS_RUNTIME,
        inject: [SERVICE_CONFIG, ReadinessRegistry, SERVICE_LOGGER],
        useFactory: (config: PaymentsConfig, readiness: ReadinessRegistry, logger: Logger) =>
          createPaymentsRuntime(config, readiness, logger, overrides),
      },
    ],
  })
  class AppModule implements OnModuleDestroy {
    readonly #runtime: PaymentsRuntime;

    constructor(@Inject(PAYMENTS_RUNTIME) runtime: PaymentsRuntime) {
      this.#runtime = runtime;
    }

    async onModuleDestroy(): Promise<void> {
      await this.#runtime.close();
    }
  }
  return AppModule;
}
