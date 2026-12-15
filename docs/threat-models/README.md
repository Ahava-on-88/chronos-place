# Threat models

One STRIDE threat model per milestone (TASKS.md M7.2, spec section 12). Each file lists what the milestone protects, where data crosses a trust boundary, the threats under each STRIDE heading, what already stops them (with the code or ADR that does it), and the risks still open.

| Milestone | File |
| --- | --- |
| M1 Identity, consent and profiles | [m1-identity-profiles.md](m1-identity-profiles.md) |
| M2 Health Vault and disclosure | [m2-health-vault.md](m2-health-vault.md) |
| M3 Discovery and matching | [m3-discovery-matching.md](m3-discovery-matching.md) |
| M4 Messaging | [m4-messaging.md](m4-messaging.md) |
| M5 Trust, safety and admin | [m5-trust-safety.md](m5-trust-safety.md) |
| M6 Notifications and payments | [m6-notifications-payments.md](m6-notifications-payments.md) |

## How to read and keep them

- **STRIDE:** Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege.
- **The worst harm here is outing.** A member's health status reaching someone they did not choose can cost them their safety, work or family. Information disclosure is weighed first in every model.
- **Open risks need an owner.** The "Owner" column names a role until the team names a person. A risk without a named person is not accepted, only recorded.
- **Update the model in the same PR** that changes a trust boundary, adds a data store, a provider or an endpoint, or closes an open risk.
- **Review:** each model is reviewed before the milestone ships and again before the private beta (M7.7). The external penetration test is checked against these files.

## Trust boundaries (spec 1.1)

1. Internet to edge (CloudFront, WAF, API gateway).
2. Edge to the GraphQL gateway, the only door for member traffic.
3. Gateway to core services over gRPC with mTLS and per-method allow-lists (ADR-0004, M2.5).
4. Core to the restricted zone: only the Disclosure Service reaches the Health Vault, over PrivateLink and mTLS (ADR-0002).
5. Staff to the admin console: OIDC SSO with phishing-resistant MFA (spec 8).
6. Third parties: SMS and email providers, liveness provider, payment stores, push services.
7. The member's own device: browser storage for chat keys (ADR-0028, ADR-0030).
