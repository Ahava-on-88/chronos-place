import { SpanStatusCode } from '@opentelemetry/api';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { scrubAttributes, ScrubbingSpanExporter } from '../src/index.js';
import { MARKER } from './helpers.js';

describe('scrubAttributes', () => {
  it('redacts sensitive keys and drops statements, query strings and raw URLs', () => {
    const clean = scrubAttributes({
      conditions: MARKER,
      'user.email': 'a.b@example.test',
      note: 'call +27 82 555 0100',
      'db.statement': `select * from t where c = '${MARKER}'`,
      'db.query.text': MARKER,
      'url.query': `condition=${MARKER}`,
      'http.url': `https://api.example.test/feed?condition=${MARKER}&x=1`,
      'http.target': `/feed?condition=${MARKER}`,
      'url.path': `/no-such-route/${MARKER}`,
      'url.full': `http://127.0.0.1/no-such-route/${MARKER}`,
      'http.status_code': 200,
      'rpc.method': 'Echo',
      list: ['ok', 'b@example.test'],
    });
    const text = JSON.stringify(clean);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain('a.b@example.test');
    expect(text).not.toContain('b@example.test');
    expect(text).not.toContain('555 0100');
    expect(clean['http.status_code']).toBe(200);
    expect(clean['rpc.method']).toBe('Echo');
    expect(clean['http.url']).toBe('[REDACTED]');
    expect(clean['url.path']).toBe('[REDACTED]');
  });
});

describe('ScrubbingSpanExporter', () => {
  it('scrubs attributes, events and status messages before export, and keeps span identity', () => {
    const inner = new InMemorySpanExporter();
    const source = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: source })],
    });
    const span = provider.getTracer('test').startSpan('GET /feed');
    span.setAttributes({ healthStatus: MARKER, 'db.statement': MARKER, 'rpc.method': 'Echo' });
    span.addEvent('exception', {
      'exception.message': `failed for a.b@example.test ${MARKER}`,
      conditions: MARKER,
    });
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'bad request from a.b@example.test' });
    span.end();

    const [original] = source.getFinishedSpans();
    if (!original) throw new Error('no span');
    new ScrubbingSpanExporter(inner).export([original], () => undefined);
    const [exported] = inner.getFinishedSpans();

    expect(exported?.name).toBe('GET /feed');
    expect(exported?.spanContext().traceId).toBe(original.spanContext().traceId);
    expect(exported?.attributes['rpc.method']).toBe('Echo');
    const everything = JSON.stringify({
      a: exported?.attributes,
      e: exported?.events,
      s: exported?.status,
    });
    expect(everything).not.toContain(MARKER);
    expect(everything).not.toContain('a.b@example.test');
    // The original span is untouched.
    expect(JSON.stringify(original.attributes)).toContain(MARKER);
  });
});
