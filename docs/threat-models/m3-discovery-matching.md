# M3 threat model: discovery and matching

**Scope:** `services/discovery`, `services/matching`, the PostGIS queries in profile, condition-aware filtering through the Disclosure Service, the web discovery screens.
**Assets:** likes, passes, matches, blocks, private mode, approximate locations, feed caches, ranking signals.
**Boundaries crossed:** gateway to discovery and matching, discovery to profile, identity, matching and the Disclosure Service, Redis.

## Threats and controls

| STRIDE | Threat | Controls in place |
| --- | --- | --- |
| Spoofing | Liking or blocking on another member's behalf | Account id from the verified token only; matching is reachable only through the gateway and allow-listed callers |
| Tampering | Forging a match by sending likes for both sides | A match is created only by matching, when both likes exist; clients never send a match id they did not receive |
| Tampering | Changing a feed cursor to see beyond the filters | Cursors are opaque, and every page is filtered again by matching and profile (ADR-0026) |
| Repudiation | Disputes over who blocked or unmatched | Matching keeps ended matches with an end reason (`ended_reason`); the app never shows who ended a match (ADR-0031 i) |
| Information disclosure | Locating a member by trilateration from distances | No coordinates leave profile; distance is rounded to at least 1 km; discovery receives order only (rule 8, ADR-0026) |
| Information disclosure | Learning someone's condition from who appears in a filtered feed | Filtering happens in the vault; the k = 20 threshold; a viewer must share to filter; filtered feeds stay in discovery's memory, never Redis (spec 4.3, M3.4) |
| Information disclosure | Ranking that reveals health data | Ranking signals hold no health data (ADR-0027) |
| Information disclosure | A private-mode member seen by people they did not like | Matching keeps private candidates only if they liked the viewer (ADR-0026 d) |
| Information disclosure | A blocked member still seeing the blocker | Blocks hide both members from each other in feeds, likes and chat (M3.1). Past matches still show a first name so either can report (ADR-0031 i) |
| Information disclosure | An erased member lingering in feeds | Feed caches hold account ids only and expire after 15 minutes (ADR-0026) |
| Denial of service | Scripted liking to farm matches or flood members | Free daily like limit at the gateway (M6.3, PR 150); gateway rate limits |
| Denial of service | Feed queries that scan too much | Indexed PostGIS query per page; p95 target 300 ms checked by `pnpm test:speed` (M3.2) |
| Elevation of privilege | Discovery calling the vault for anything but filtering | Discovery's only allowed vault method is `FilterEligibleSubjects` (allow-list, M2.5) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| Several accounts moving their area to narrow down a member's location | Rounding slows this but does not stop many accounts working together. Repeat-offender signals come in M5.8 | Trust and safety lead |
| A compromised discovery service probing the filter | See the M2 model; needs call-pattern monitoring (M7.4) | Platform lead |
| Load at launch scale not yet measured end to end | k6 load tests are M7.3 | Platform lead |
