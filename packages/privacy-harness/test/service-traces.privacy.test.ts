import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createPrivacyHarness } from '../src/index.js';

// Loading the service code through OpenTelemetry's loader hook is slow in a cold worker: about 1 s
// here and 11 s or more on a busy CI runner, where 20 s was not always enough.
const LOADS_THROUGH_THE_HOOK_MS = 60_000;

/*
 * Production starts tracing with `node --import @chronos/service-kit/instrument`, before any service
 * code loads: under ES modules that is the only way OpenTelemetry can patch `http` and
 * `@grpc/grpc-js`. This file does the same, so the service and its fixtures are imported only after
 * the preload has run.
 */
describe('a running service leaks nothing through the spans it exports', () => {
  it(
    'sends spans for its HTTP and gRPC calls with no personal or health data in them',
    async () => {
      const harness = createPrivacyHarness();
      const { startCollector } = await import('./fixtures/collector.js');
      const collector = await startCollector((body) => {
        harness.traces.capture(body);
      });
      try {
        process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] = collector.endpoint;
        process.env['SERVICE_NAME'] = 'probe';
        await import('@chronos/service-kit/instrument');
        // Vitest loads ES-module imports of CommonJS packages without passing them to OpenTelemetry's
        // require hook, so gRPC is loaded once here, after tracing started, to be patched as in
        // production.
        createRequire(import.meta.url)('@grpc/grpc-js');

        const { startProbe } = await import('./fixtures/probe-service.js');
        const probe = await startProbe({ harness, mode: 'redact' });
        const { markers } = harness;
        const fetchHere = harness.http.recordingFetch({ recordRequestUrl: false });
        const q = encodeURIComponent;
        await fetchHere(
          `${probe.http}/clean/log?note=${q(markers.healthText())}&email=${q(markers.email())}`,
        );
        await fetchHere(`${probe.http}/clean/error?who=${q(markers.phone())}`);
        await fetchHere(
          `${probe.http}/no-such-route/${q(markers.healthText())}?secret=${q(markers.secret())}`,
        );
        await probe.echo.echo(markers.conditionCode());
        await probe.echo.boom(markers.email());
        // Stopping the service flushes its spans to the collector.
        await probe.stop();
      } finally {
        collector.stop();
        delete process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
        delete process.env['SERVICE_NAME'];
      }

      expect(harness.traces.texts().join('')).toContain('EchoService');
      harness.assertClean();
    },
    LOADS_THROUGH_THE_HOOK_MS,
  );
});
