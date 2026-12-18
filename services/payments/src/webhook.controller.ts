import { constantTimeEqual } from '@chronos/crypto';
import type { Logger } from '@chronos/logger';
import { SERVICE_LOGGER } from '@chronos/service-kit';
import { Body, Controller, Headers, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { ApplyOutcome } from './entitlement-store.js';
import { entitlementFrom, revenueCatWebhook } from './revenuecat.js';
import type { PaymentsRuntime } from './runtime.js';

export const PAYMENTS_RUNTIME = Symbol('PAYMENTS_RUNTIME');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Reply {
  status: (code: number) => unknown;
}

type Result = { status: ApplyOutcome | 'ignored' } | { error: string };

/**
 * RevenueCat webhooks (spec 2). RevenueCat retries until it gets a 200, so a duplicate or an event
 * this service doesn't act on still gets one. Responses carry no detail beyond a fixed word.
 */
@Controller('webhooks')
export class WebhookController {
  readonly #runtime: PaymentsRuntime;
  readonly #logger: Logger;

  constructor(
    @Inject(PAYMENTS_RUNTIME) runtime: PaymentsRuntime,
    @Inject(SERVICE_LOGGER) logger: Logger,
  ) {
    this.#runtime = runtime;
    this.#logger = logger;
  }

  @Post('revenuecat')
  @HttpCode(200)
  async revenueCat(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply,
  ): Promise<Result> {
    const secret = this.#runtime.webhookSecret;
    if (secret === undefined) {
      reply.status(503);
      return { error: 'unavailable' };
    }
    if (
      authorization === undefined ||
      !constantTimeEqual(authorization, `Bearer ${secret.reveal()}`)
    ) {
      reply.status(401);
      return { error: 'unauthorized' };
    }
    const parsed = revenueCatWebhook.safeParse(body);
    if (!parsed.success) {
      reply.status(400);
      return { error: 'invalid' };
    }
    const event = parsed.data.event;
    const accountId = event.app_user_id;
    if (event.environment !== this.#runtime.environment || !accountId || !UUID.test(accountId)) {
      this.#logger.info({ type: event.type }, 'revenuecat event ignored');
      return { status: 'ignored' };
    }
    const status = await this.#runtime.store.apply(
      event.id,
      accountId.toLowerCase(),
      new Date(event.event_timestamp_ms),
      entitlementFrom(event),
    );
    this.#logger.info({ type: event.type, outcome: status }, 'revenuecat event handled');
    return { status };
  }
}
