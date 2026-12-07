'use client';

/**
 * Adding a photo or recording a voice note (ADR-0032). Both are checked before sending: a chosen
 * photo is re-saved without metadata and shown, a recording can be played back, and only Send
 * uploads anything.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { PhotoFile, VoiceFile } from '@/lib/chat/engine';
import { clock } from '@/lib/chat/media';
import { PhotoTooBig, reencodePhoto } from '@/lib/chat/photo';
import { MicrophoneBlocked, type Recording, startRecording } from '@/lib/chat/recorder';
import { CHAT_COPY } from './chat-copy';

type Draft =
  { kind: 'photo'; file: PhotoFile; url: string } | { kind: 'voice'; file: VoiceFile; url: string };

export function MediaComposer({
  disabled,
  onSendPhoto,
  onSendVoice,
}: {
  disabled: boolean;
  onSendPhoto: (photo: PhotoFile) => Promise<void>;
  onSendVoice: (voice: VoiceFile) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const recording = useRef<Recording | undefined>(undefined);
  const [seconds, setSeconds] = useState<number | undefined>();
  const [draft, setDraft] = useState<Draft | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  // Leaving the chat mid-recording releases the microphone; a preview's URL is revoked.
  useEffect(
    () => () => {
      recording.current?.cancel();
    },
    [],
  );
  useEffect(
    () => () => {
      if (draft) URL.revokeObjectURL(draft.url);
    },
    [draft],
  );

  const choosePhoto = async (file: File | undefined) => {
    if (!file) return;
    setProblem(undefined);
    try {
      const photo = await reencodePhoto(file);
      const url = URL.createObjectURL(new Blob([photo.bytes], { type: 'image/jpeg' }));
      setDraft({ kind: 'photo', file: photo, url });
    } catch (error) {
      setProblem(error instanceof PhotoTooBig ? CHAT_COPY.photoTooBig : CHAT_COPY.photoFailed);
    }
  };

  const stop = async () => {
    const current = recording.current;
    recording.current = undefined;
    setSeconds(undefined);
    if (!current) return;
    try {
      const voice = await current.stop();
      if (voice.bytes.byteLength === 0) throw new Error('empty');
      setDraft({
        kind: 'voice',
        file: voice,
        url: URL.createObjectURL(new Blob([voice.bytes], { type: voice.mime })),
      });
    } catch {
      setProblem(CHAT_COPY.voiceFailed);
    }
  };

  const record = async () => {
    setProblem(undefined);
    try {
      recording.current = await startRecording(setSeconds, () => void stop());
      setSeconds(0);
    } catch (error) {
      setProblem(
        error instanceof MicrophoneBlocked ? CHAT_COPY.microphoneBlocked : CHAT_COPY.voiceFailed,
      );
    }
  };

  const send = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      if (draft.kind === 'photo') await onSendPhoto(draft.file);
      else await onSendVoice(draft.file);
      setDraft(undefined);
    } finally {
      setBusy(false);
    }
  };

  if (seconds !== undefined)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" aria-live="polite">
          {CHAT_COPY.recording(clock(seconds))}
        </p>
        <Button size="sm" onClick={() => void stop()}>
          {CHAT_COPY.stop}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            recording.current?.cancel();
            recording.current = undefined;
            setSeconds(undefined);
          }}
        >
          {CHAT_COPY.cancel}
        </Button>
      </div>
    );

  if (draft)
    return (
      <div className="flex flex-wrap items-end gap-2">
        {draft.kind === 'photo' ? (
          <img
            src={draft.url}
            alt={CHAT_COPY.yourPhoto}
            width={draft.file.width}
            height={draft.file.height}
            className="h-auto max-h-40 w-auto max-w-full rounded-xl"
          />
        ) : (
          // A member's own recording has no captions to offer; an empty <track> would only pretend.
          // On-device, opt-in transcription is the approved follow-up (its own ADR).
          // eslint-disable-next-line jsx-a11y/media-has-caption -- no captions exist for a member recording
          <audio
            controls
            src={draft.url}
            aria-label={CHAT_COPY.yourVoice(clock(draft.file.seconds))}
          />
        )}
        <Button size="sm" disabled={busy} onClick={() => void send()}>
          {CHAT_COPY.send}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setDraft(undefined);
          }}
        >
          {CHAT_COPY.discard}
        </Button>
      </div>
    );

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {CHAT_COPY.addPhoto}
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          void choosePhoto(file);
        }}
      />
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void record()}>
        {CHAT_COPY.recordVoice}
      </Button>
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}
