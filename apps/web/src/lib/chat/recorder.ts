import { ATTACHMENT_LIMITS } from '@chronos/contracts/chat';
import type { VoiceFile } from './engine';

/** Formats the browser can record, best first (Opus where possible). */
const TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];

export class MicrophoneBlocked extends Error {
  constructor() {
    super('microphone blocked');
  }
}

export interface Recording {
  /** Stops and gives the voice note. */
  stop(): Promise<VoiceFile>;
  /** Stops and throws the recording away. */
  cancel(): void;
}

/**
 * Records a voice note (ADR-0032 c). The microphone is asked for only when the member presses
 * record, released as soon as recording stops, and recording stops by itself at 2 minutes.
 * Nothing is sent anywhere until the member presses Send.
 */
export async function startRecording(
  onTick: (seconds: number) => void,
  onLimit: () => void,
  now: () => number = () => performance.now(),
): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch {
    throw new MicrophoneBlocked();
  }
  const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const started = now();
  const elapsed = () => Math.min((now() - started) / 1000, ATTACHMENT_LIMITS.maxVoiceSeconds);
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    clearInterval(timer);
  };
  const timer = setInterval(() => {
    const seconds = elapsed();
    onTick(seconds);
    if (seconds >= ATTACHMENT_LIMITS.maxVoiceSeconds) onLimit();
  }, 250);
  recorder.start(1000);

  return {
    stop: () =>
      new Promise<VoiceFile>((resolve, reject) => {
        const seconds = elapsed();
        recorder.onstop = () => {
          release();
          const mime =
            (recorder.mimeType || mimeType || 'audio/webm').split(';')[0] ?? 'audio/webm';
          const blob = new Blob(chunks, { type: mime });
          blob.arrayBuffer().then((buffer) => {
            resolve({ bytes: new Uint8Array(buffer), seconds, mime });
          }, reject);
        };
        if (recorder.state === 'inactive') recorder.onstop(new Event('stop'));
        else recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = release;
      if (recorder.state === 'inactive') release();
      else recorder.stop();
      chunks.length = 0;
    },
  };
}
