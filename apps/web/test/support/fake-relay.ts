/**
 * TEST ONLY. The messaging service's rules (ADR-0029) in memory: one device per account, replaced
 * by a new identity key with its waiting envelopes; one-time keys handed out once, then the
 * fallback; envelopes until acked; sends only within a match. Records everything it was sent, so
 * tests can check the server never sees plaintext.
 */
import {
  type ChatApi,
  ChatUnavailable,
  DeviceChanged,
  type KeyBundle,
  type ReceivedEnvelope,
  type SignedKey,
} from '../../src/lib/chat/api';

interface Device {
  id: string;
  identityKey: string;
  signingKey: string;
  fallback: SignedKey;
  oneTimeKeys: SignedKey[];
}

export class FakeRelay {
  readonly devices = new Map<string, Device>();
  readonly envelopes: (ReceivedEnvelope & { to: string; deviceId: string })[] = [];
  /** Everything sent to the relay, as the server would see it. */
  readonly seen: string[] = [];
  /** matchId -> the two account ids. */
  readonly matches = new Map<string, [string, string]>();
  /** Uploaded ciphertext by attachment id: what the storage bucket would hold. */
  readonly files = new Map<string, { matchId: string; bytes: Uint8Array<ArrayBuffer> }>();
  /** Upload links handed out, with the length each must be. */
  readonly #uploads = new Map<string, { attachmentId: string; byteLength: number }>();
  /** Lets a test tamper with the next bundle. */
  tamper: ((bundle: KeyBundle) => KeyBundle) | undefined;
  #n = 0;
  #tick = 0;

  /** One clock for the relay and the apps in a test, a second per reading. */
  readonly now = (): Date => {
    this.#tick += 1;
    return new Date(Date.UTC(2026, 11, 1, 12, 0, 0) + this.#tick * 1000);
  };

  match(matchId: string, a: string, b: string): void {
    this.matches.set(matchId, [a, b]);
  }

  #other(matchId: string, me: string): string {
    const pair = this.matches.get(matchId);
    if (!pair?.includes(me)) throw new ChatUnavailable();
    return pair[0] === me ? pair[1] : pair[0];
  }

  /** The API as one member's app sees it. */
  as(accountId: string): ChatApi {
    return {
      publishKeys: (input) => {
        this.seen.push(JSON.stringify(input));
        const current = this.devices.get(accountId);
        const same =
          current?.identityKey === input.identityKey && current.signingKey === input.signingKey;
        if (!same && !input.fallbackKey) return Promise.reject(new Error('fallback required'));
        let device: Device;
        if (same) {
          device = current;
        } else {
          this.#n += 1;
          device = {
            id: `00000000-0000-4000-8000-${String(this.#n).padStart(12, '0')}`,
            identityKey: input.identityKey,
            signingKey: input.signingKey,
            fallback: input.fallbackKey as SignedKey,
            oneTimeKeys: [],
          };
          if (current) {
            for (let i = this.envelopes.length - 1; i >= 0; i -= 1)
              if (this.envelopes[i]?.deviceId === current.id) this.envelopes.splice(i, 1);
          }
          this.devices.set(accountId, device);
        }
        if (input.fallbackKey) device.fallback = input.fallbackKey;
        device.oneTimeKeys.push(...input.oneTimeKeys);
        return Promise.resolve({
          deviceId: device.id,
          oneTimeKeyCount: device.oneTimeKeys.length,
          replaced: !same,
        });
      },
      claimKeys: (matchId) => {
        const other = this.#other(matchId, accountId);
        const device = this.devices.get(other);
        if (!device) return Promise.reject(new ChatUnavailable());
        const bundle: KeyBundle = {
          deviceId: device.id,
          identityKey: device.identityKey,
          signingKey: device.signingKey,
          oneTimeKey: device.oneTimeKeys.shift() ?? null,
          fallbackKey: device.fallback,
        };
        return Promise.resolve(this.tamper ? this.tamper(bundle) : bundle);
      },
      send: (input) => {
        this.seen.push(JSON.stringify(input));
        const other = this.#other(input.matchId, accountId);
        const device = this.devices.get(other);
        if (!device) return Promise.reject(new ChatUnavailable());
        if (device.id !== input.recipientDeviceId) return Promise.reject(new DeviceChanged());
        this.#n += 1;
        const envelope = {
          id: `eeeeeeee-0000-4000-8000-${String(this.#n).padStart(12, '0')}`,
          matchId: input.matchId,
          senderDeviceId: input.deviceId,
          kind: input.kind,
          ciphertext: input.ciphertext,
          sentAt: this.now().toISOString(),
          to: other,
          deviceId: device.id,
        };
        this.envelopes.push(envelope);
        return Promise.resolve({ id: envelope.id, sentAt: envelope.sentAt });
      },
      list: (deviceId) => {
        const mine = this.envelopes
          .filter((e) => e.to === accountId && e.deviceId === deviceId)
          .map((e) => ({
            id: e.id,
            matchId: e.matchId,
            senderDeviceId: e.senderDeviceId,
            kind: e.kind,
            ciphertext: e.ciphertext,
            sentAt: e.sentAt,
          }));
        return Promise.resolve({ envelopes: mine });
      },
      ack: (deviceId, ids) => {
        let n = 0;
        for (let i = this.envelopes.length - 1; i >= 0; i -= 1) {
          const e = this.envelopes[i];
          if (e?.to === accountId && e.deviceId === deviceId && ids.includes(e.id)) {
            this.envelopes.splice(i, 1);
            n += 1;
          }
        }
        return Promise.resolve(n);
      },
      createAttachmentUpload: (matchId, kind, byteLength) => {
        this.#other(matchId, accountId);
        this.seen.push(JSON.stringify({ matchId, kind, byteLength }));
        this.#n += 1;
        const attachmentId = `aaaaaaaa-0000-4000-8000-${String(this.#n).padStart(12, '0')}`;
        const uploadUrl = `https://storage.test/put/${attachmentId}`;
        this.#uploads.set(uploadUrl, { attachmentId, byteLength });
        this.files.set(attachmentId, { matchId, bytes: new Uint8Array() });
        return Promise.resolve({ attachmentId, uploadUrl });
      },
      attachmentLink: (attachmentId) => {
        const file = this.files.get(attachmentId);
        if (!file || file.bytes.byteLength === 0) return Promise.reject(new ChatUnavailable());
        this.#other(file.matchId, accountId);
        return Promise.resolve(`https://storage.test/get/${attachmentId}`);
      },
      upload: (url, ciphertext) => {
        const upload = this.#uploads.get(url);
        const file = upload && this.files.get(upload.attachmentId);
        if (!upload || !file || upload.byteLength !== ciphertext.byteLength)
          return Promise.reject(new Error('upload refused'));
        this.#uploads.delete(url);
        file.bytes = ciphertext.slice();
        return Promise.resolve();
      },
      download: (url) => {
        const file = this.files.get(url.replace('https://storage.test/get/', ''));
        if (!file) return Promise.reject(new ChatUnavailable());
        return Promise.resolve(file.bytes.slice());
      },
    };
  }

  /** The server deleting a file (30 days, unmatch, block). */
  deleteFile(attachmentId: string): void {
    this.files.delete(attachmentId);
  }

  /** Delivers to the server's store an envelope the test made up (garbage, replays…). */
  inject(to: string, envelope: Omit<ReceivedEnvelope, 'id'>): void {
    const device = this.devices.get(to);
    if (!device) throw new Error('no device');
    this.#n += 1;
    this.envelopes.push({
      ...envelope,
      id: `ffffffff-0000-4000-8000-${String(this.#n).padStart(12, '0')}`,
      to,
      deviceId: device.id,
    });
  }
}
