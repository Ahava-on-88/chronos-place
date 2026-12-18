import { createLogger } from '@chronos/logger';
import { ReadinessRegistry, serviceConfigSchema } from '@chronos/service-kit';
import { describe, expect, it } from 'vitest';
import { safetyConfig } from '../src/config.js';
import { createSafetyRuntime, type SafetyConfig, SafetyConfigError } from '../src/runtime.js';

const logger = createLogger({ service: 'safety-test', destination: { write: () => undefined } });

const config = (): SafetyConfig =>
  serviceConfigSchema(safetyConfig).parse({
    NODE_ENV: 'production',
    SERVICE_NAME: 'safety',
    GRPC_TLS_CERT_PATH: '/certs/tls.crt',
    GRPC_TLS_KEY_PATH: '/certs/tls.key',
    GRPC_TLS_CA_PATH: '/certs/ca.crt',
    DATABASE_URL: 'postgres://safety:synthetic@db.invalid:5432/core',
  });

describe('safety runtime', () => {
  it('refuses the test inbox outside development, so real alerts are never swallowed', () => {
    expect(() => createSafetyRuntime(config(), new ReadinessRegistry(), logger)).toThrow(
      SafetyConfigError,
    );
  });
});
