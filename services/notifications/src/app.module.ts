import type { Logger } from '@chronos/logger';
import { ReadinessRegistry, SERVICE_CONFIG, SERVICE_LOGGER } from '@chronos/service-kit';
import { Inject, Module, type OnModuleDestroy, type Type } from '@nestjs/common';
import {
  createNotificationsRuntime,
  type NotificationsConfig,
  type NotificationsRuntime,
  type RuntimeOverrides,
} from './runtime.js';

export const NOTIFICATIONS_RUNTIME = Symbol('NOTIFICATIONS_RUNTIME');

/** Root module of the notifications service (TASKS M6.1). */
export function createAppModule(overrides: RuntimeOverrides = {}): Type {
  @Module({
    providers: [
      {
        provide: NOTIFICATIONS_RUNTIME,
        inject: [SERVICE_CONFIG, ReadinessRegistry, SERVICE_LOGGER],
        useFactory: (config: NotificationsConfig, readiness: ReadinessRegistry, logger: Logger) =>
          createNotificationsRuntime(config, readiness, logger, overrides),
      },
    ],
  })
  class AppModule implements OnModuleDestroy {
    readonly #runtime: NotificationsRuntime;

    constructor(@Inject(NOTIFICATIONS_RUNTIME) runtime: NotificationsRuntime) {
      this.#runtime = runtime;
    }

    async onModuleDestroy(): Promise<void> {
      await this.#runtime.close();
    }
  }
  return AppModule;
}
