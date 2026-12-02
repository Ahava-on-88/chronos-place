import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as messaging from '../gen/chronos/messaging/v1/messaging.js';
import { EnvelopeKind, MESSAGING_SERVICE_NAME } from '../gen/chronos/messaging/v1/messaging.js';

const PROTO = readFileSync(
  new URL('../proto/chronos/messaging/v1/messaging.proto', import.meta.url),
  'utf8',
);

type Message = {
  encode: (m: never) => { finish: () => Uint8Array };
  decode: (b: Uint8Array) => unknown;
  fromPartial: (p: object) => never;
};

const messages = (Object.entries(messaging) as [string, unknown][]).filter(
  ([, value]) =>
    typeof value === 'object' && value !== null && 'fromPartial' in value && 'encode' in value,
) as unknown as [string, Message][];

/** Field names and types of every message in the proto, keyed by message name. */
const protoFields = (): Map<string, [type: string, name: string][]> => {
  const fields = new Map<string, [string, string][]>();
  for (const match of PROTO.matchAll(/^message (\w+) \{([^}]*)\}/gm)) {
    const [, name = '', body = ''] = match;
    fields.set(
      name,
      [...body.matchAll(/^\s+(?:repeated )?([\w.]+) (\w+) = \d+;/gm)].map(
        (m) => [m[1] ?? '', m[2] ?? ''] as [string, string],
      ),
    );
  }
  return fields;
};

describe('messaging protobuf messages', () => {
  it('generates the service and every message', () => {
    expect(MESSAGING_SERVICE_NAME).toBe('MessagingService');
    expect(messages.map(([name]) => name).sort()).toEqual([...protoFields().keys()].sort());
  });

  it.each(messages)('%s survives an encode/decode round trip (empty)', (_name, message) => {
    const value = message.fromPartial({});
    expect(message.decode(message.encode(value).finish())).toEqual(value);
  });

  it('round-trips an envelope with its ciphertext bytes unchanged', () => {
    const ciphertext = Buffer.from([0, 1, 2, 254, 255]);
    const response = messaging.ListEnvelopesResponse.fromPartial({
      envelopes: [
        {
          envelopeId: 'env-1',
          matchId: 'match-1',
          senderDeviceId: 'dev-1',
          kind: EnvelopeKind.ENVELOPE_KIND_PRE_KEY,
          ciphertext,
          sentAt: new Date('2026-11-29T12:00:00.000Z'),
        },
      ],
      nextPageToken: '',
    });
    const decoded = messaging.ListEnvelopesResponse.decode(
      messaging.ListEnvelopesResponse.encode(response).finish(),
    );
    expect(decoded).toEqual(response);
    expect([...(decoded.envelopes[0]?.ciphertext ?? [])]).toEqual([...ciphertext]);
  });

  it('keeps the unspecified kind at zero, so an unset kind is never a real one', () => {
    expect(EnvelopeKind.ENVELOPE_KIND_UNSPECIFIED).toBe(0);
  });
});

describe('privacy: the relay carries keys and ciphertext only (ADR-0028, ADR-0029)', () => {
  it('has no plaintext, preview, health or location fields', () => {
    for (const [name, fields] of protoFields())
      for (const [, field] of fields)
        expect(field, `${name}.${field}`).not.toMatch(
          /plain|^text|body|preview|content|health|condition|disclos|location|latitude|longitude|phone|name/i,
        );
  });

  it('carries message content only as opaque bytes', () => {
    for (const [name, fields] of protoFields())
      for (const [type, field] of fields)
        if (field === 'ciphertext') expect(type, `${name}.${field}`).toBe('bytes');
  });

  it('never returns the sender account id to the recipient, only the match and device', () => {
    expect(
      protoFields()
        .get('Envelope')
        ?.map(([, field]) => field),
    ).toEqual(['envelope_id', 'match_id', 'sender_device_id', 'kind', 'ciphertext', 'sent_at']);
  });
});

describe('privacy: attachments carry no kind to storage and no content (ADR-0032)', () => {
  it('never names a content type, file name or text', () => {
    for (const name of ['CreateAttachmentUploadRequest', 'GetAttachmentLinkResponse'])
      expect(PROTO).toContain(`message ${name}`);
    expect(PROTO).not.toMatch(/content_type|mime|file_name|filename/);
  });
});
