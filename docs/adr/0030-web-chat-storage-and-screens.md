# ADR-0030: Web chat: where history lives, how trust works, and what the screens say

Status: Accepted (2026-12-01; product owner approved the wording, the security-notice behaviour and auto sign-out keeping history). Builds on ADR-0028 and ADR-0029.

## Decisions
- **a. One encrypted chat database per member per browser** (IndexedDB `chronos-chat-v1-<account id>`).
  - Every value is sealed with AES-GCM under a non-extractable WebCrypto key, and bound to its storage key. That includes the Olm account, the sessions, the history and the 32-byte pickle key.
  - Another member signing in on the same browser never opens it.
- **b. Which sign-outs keep history** (approved):
  - Idle sign-out (15 minutes) and quick exit keep the database, locked to that member, and reopen it when they sign back in here.
  - Only **Sign out** in Profile deletes it, after the approved confirmation.
- **c. Trust on first use, with a notice.**
  - A match's first identity key is trusted.
  - A different key later adds the approved notice ("…chat security changed…"), and the chat carries on with no confirmation.
  - Signatures on claimed keys are always checked; a bad one means nothing is sent.
  - Comparing safety numbers is a later feature.
- **d. Messages are versioned payloads** (`{v:1, type:'text', …}`, 4,000 characters at most).
  - A type this version doesn't know is shown as needing a newer version.
  - A message that can't be opened is shown as such, and acknowledged so it can't block the inbox.
- **e. The tab title says only "(n) New message",** never who or what. Page titles stay neutral ("Chat").
- **f. The CSP adds `'wasm-unsafe-eval'` to `script-src`.** WebAssembly can't compile under the CSP without it. It allows WebAssembly only, not JavaScript `eval`.
- **g. Delivery:** the `/api/graphql/ws` rewrite to the gateway's socket, a sync every 30 seconds, and a sync when the tab comes back. Web Locks keep tabs from moving the same ratchet at once.
- **h. Wording:** all chat wording is in `apps/web/src/components/chat/chat-copy.ts`, as approved, and changes only with product approval.

- **i. The health card in chat** (M4.4, approved 2026-12-01).
  - Sharing goes through the Disclosure Service first (`shareHealthCard(matchId, scope)`, or `revokeHealthShare`). Only then does the chat get a pointer message (`card-shared` or `card-stopped`), whose strict schema can't carry any health information.
  - The member chooses the scope each time: "Only my conditions", which is preselected as the smaller disclosure, or "Everything on my health card".
  - The match reads the card with `healthProfileOf` (audited, never cached), and the dialog closes when the lease ends.
  - "Stop sharing" sits on the sender's latest line. The sender's own "stopped" line isn't shown (its wording isn't approved); the button simply goes.

## Consequences
- Trust on first use means a server that swapped keys before a first message could read that conversation until the key-change notice appeared. Safety-number comparison would close this; it's planned.
- The encryption module is loaded from `/chat-crypto/` (built by `packages/chat-crypto`). Until it's built and installed, chat says it isn't available.
