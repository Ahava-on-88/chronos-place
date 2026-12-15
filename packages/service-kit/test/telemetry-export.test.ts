import { createRequire, register } from 'node:module';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Loading the service code through OpenTelemetry's loader hook is slow in a cold worker: about 1 s
// here and 11 s or more on a busy CI runner, where 20 s was not always enough.
const LOADS_THROUGH_THE_HOOK_MS = 60_000;

/*
 * Under ES modules OpenTelemetry only patches `http` and `@grpc/grpc-js` when its loader hook is
 * registered and tracing has started before those modules are loaded (see src/instrument.ts, which
 * production loads with `node --import @chronos/service-kit/instrument`). This test does the same in
 * one process: it registers the hook and starts tracing, and only then loads the service code.
 *
 * `@grpc/grpc-js` is required once by hand after tracing starts: Vitest loads ES-module imports of
 * CommonJS packages without passing them to the require hook, so without this the gRPC server would
 * not be traced here (a plain `node --import` start patches it on import).
 */
describe('OTLP export from a running service', () => {
  let collector: Server | undefined;
  afterEach(() => {
    collector?.close();
  });

  it(
    'sends scrubbed spans to the collector',
    async () => {
      const bodies: string[] = [];
      collector = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (c: Buffer) => chunks.push(c));
        request.on('end', () => {
          if (request.url === '/v1/traces') bodies.push(Buffer.concat(chunks).toString('latin1'));
          response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        });
      });
      const collectorPort = await new Promise<number>((resolve, reject) => {
        collector?.listen(0, '127.0.0.1', () => {
          const address = collector?.address();
          if (address !== null && typeof address === 'object') resolve(address.port);
          else reject(new Error('no port'));
        });
      });
      const endpoint = `http://127.0.0.1:${String(collectorPort)}`;

      register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
      const { startTelemetry, TELEMETRY_KEY } = await import('../src/telemetry.js');
      (globalThis as Record<symbol, unknown>)[TELEMETRY_KEY] = startTelemetry({
        serviceName: 'telemetry-test',
        endpoint,
      });
      createRequire(import.meta.url)('@grpc/grpc-js');

      const { bootstrapService } = await import('../src/index.js');
      const { call, captureLogger, ECHO_PROTO, EchoModule, freePort, grpcClients, MARKER } =
        await import('./helpers.js');

      const httpPort = await freePort();
      const grpcPort = await freePort();
      const service = await bootstrapService({
        module: EchoModule,
        grpc: { packageName: 'chronos.test.v1', protoPath: ECHO_PROTO },
        env: {
          NODE_ENV: 'test',
          SERVICE_NAME: 'telemetry-test',
          HTTP_PORT: String(httpPort),
          GRPC_PORT: String(grpcPort),
          SHUTDOWN_DRAIN_MS: '0',
          OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
        },
        logger: captureLogger().logger,
        onInvalidConfig: 'throw',
        installSignalHandlers: false,
        exit: () => undefined,
      });
      const clients = grpcClients(
        grpcPort,
        path.resolve(import.meta.dirname, '../proto/grpc/health/v1/health.proto'),
      );
      await call(clients.echo.echo({ text: 'hello' }));
      await fetch(`http://127.0.0.1:${String(httpPort)}/missing?condition=${MARKER}`);
      clients.close();
      await service.shutdown('test');

      const sent = bodies.join('\n');
      expect(sent).toContain('telemetry-test');
      expect(sent).toContain('EchoService/Echo');
      expect(sent).not.toContain(MARKER);
    },
    LOADS_THROUGH_THE_HOOK_MS,
  );
});
