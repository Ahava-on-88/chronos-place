import { afterEach, describe, expect, it } from 'vitest';
import { createPrivacyHarness, type PrivacyHarness } from '../src/index.js';
import { startProbe, type Probe } from './fixtures/probe-service.js';

// Exported spans are checked in service-traces.privacy.test.ts, which starts tracing before any
// service code loads, as production does.
describe('a running service leaks nothing through logs, errors, URLs or gRPC', () => {
  let harness: PrivacyHarness;
  let probe: Probe | undefined;

  afterEach(async () => {
    await probe?.stop();
    probe = undefined;
    harness.assertClean();
  });

  async function run(mode: 'redact' | 'allowlist'): Promise<void> {
    harness = createPrivacyHarness();
    probe = await startProbe({ harness, mode });

    const { markers } = harness;
    // The request URLs are the test's inputs, so only what the service sends back is recorded.
    const fetchHere = harness.http.recordingFetch({ recordRequestUrl: false });
    const q = encodeURIComponent;

    await fetchHere(
      `${probe.http}/clean/log?note=${q(markers.healthText())}&email=${q(markers.email())}`,
    );
    await fetchHere(`${probe.http}/clean/error?who=${q(markers.phone())}`);
    await fetchHere(`${probe.http}/clean/domain`);
    await fetchHere(
      `${probe.http}/no-such-route/${q(markers.healthText())}?secret=${q(markers.secret())}`,
    );
    await fetchHere(`${probe.http}/healthz`);
    await fetchHere(`${probe.http}/readyz`);
    await probe.echo.echo(markers.conditionCode());
    await probe.echo.boom(markers.email());
    await probe.stop();
    probe = undefined;
  }

  it('in the default (redacting) mode', async () => {
    await run('redact');
    expect(harness.logs.texts().length).toBeGreaterThan(0);
    expect(harness.http.texts().join('')).toContain('Internal error');
  });

  it('in allow-list mode, as restricted services run', async () => {
    await run('allowlist');
    expect(harness.logs.texts().length).toBeGreaterThan(0);
  });

  it('gives callers only generic errors', async () => {
    await run('redact');
    expect(harness.grpc.texts().join('')).toContain('Internal error');
    expect(harness.http.texts().join('')).toContain('Not found');
  });
});
