# ADR-0032: Photos and voice notes in chat

Status: Accepted (2026-12-01; the product owner approved the plan, the limits and the wording). Builds on ADR-0028, ADR-0029 and ADR-0024's storage set-up.

## Decisions
- **a. Encrypted in the browser, one key per file.**
  - Each photo or voice note is encrypted with a fresh AES-256-GCM key and IV from WebCrypto, then uploaded.
  - The key, IV, SHA-256 of the ciphertext, the type and the size (or duration) travel **only inside the end-to-end encrypted chat message**, as a versioned payload (`photo` or `voice`).
  - The server and storage hold ciphertext, and never learn the type: uploads are `application/octet-stream`.
- **b. Photos are re-saved before encryption.** They're drawn onto a canvas and saved as JPEG, at most 2048 px on the longest side, which removes EXIF (location, camera, time).
  - The original file is never uploaded. At most 10 MB is accepted, as approved.
- **c. Voice notes** are recorded with MediaRecorder (Opus where the browser supports it) and stop by themselves at 2 minutes, as approved.
  - **Transcription** comes later: on the device, opt-in, with a model we host (its own ADR).
- **d. Storage and links.**
  - A private bucket of its own (`chat-media`) holds objects under random keys.
  - The messaging service signs short-lived links: a PUT for exactly the declared length (10 minutes), and a GET (5 minutes).
  - A GET link is signed only for the uploader or the other member of the match, while the match is active and unblocked (matching's `GetRelationship`, failing closed).
- **e. Deletion:**
  - 30 days after upload;
  - at once when the match ends, when either member blocks, or on account erasure (files the member uploaded, and files in their matches);
  - an upload never finished is deleted with the rest after 30 days.
- **f. Limits:** a photo's ciphertext is at most 10 MiB plus 1 KiB, a voice note's at most 4 MiB. Uploads count toward the 30-sends-a-minute chat limit.

## Consequences
- The server can see that a file of a given size was sent in a match, and when. It can't see what the file is or what it contains.
- Files are kept no longer than the envelopes that point to them (30 days).
- **Like messages, a received photo or voice note lives only in the browser that received it.** After 30 days, or once the match ends, the file can no longer be fetched, so the chat shows "no longer available".
- The CSP gets `media-src 'self' blob:`, so decrypted voice notes can play.
- The microphone is allowed on the chat page only (`Permissions-Policy: microphone=(self)` on `/chat/:matchId`; `microphone=()` everywhere else). It is asked for only when the member presses "Record a voice note" and released when recording stops.
- Voice notes have no captions until on-device transcription arrives. The `jsx-a11y/media-has-caption` rule is turned off on the two voice-note players, with a reason, instead of adding an empty `<track>`. No captions for now was approved on 2026-12-01. It is a known accessibility gap (WCAG 1.2.1) that transcription closes.
- Photos and voice notes are previewed before sending. Only Send uploads anything.
