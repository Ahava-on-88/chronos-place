# ADR-0034: Date safety with a trusted contact who agrees first, emails from "Safety check-in"

Status: Accepted (2026-12-18; the product owner chose to build it and to leave the app's name out of every message to the contact.)

## Context

- **TASKS M5.7** asks for safety tips before a first meeting, a check-in timer, and sharing a date with a trusted contact by SMS or email, with nothing about health. A missed check-in must alert the contact.
- **The contact isn't a member.** We hold their name and address only because a member typed them in, and we send them email they didn't ask for.
- **The app's name is itself sensitive.** Chronos Place is for people living with chronic conditions, so an email that names it tells the contact something about the member's health.
- **No email or SMS provider is chosen yet.** Identity already sends sign-in codes to the local Mailpit inbox until one is.

## Decisions

- **a. A new `services/safety`.** It owns trusted contacts and check-ins, in its own `safety` schema in the core database. It has a gRPC API for the gateway only, an outbox, and it joins account erasure (`account.erasure_confirmed` with `service: "safety"`). It never touches health data.
- **b. One contact per member, who agrees first.** Setting a contact emails them a link; alerts go only to a contact who opened it. The link carries a random 32-byte token in the URL fragment (`/safety/confirm#…`), so it never reaches a server log or a referrer; we store only its SHA-256, it works once and for 7 days. A stranger who ignores the email never hears from us again.
- **c. At most 5 invitations per member in 24 hours.** Each one emails an address the member typed, so the limit stops the feature being used to send unwanted mail. Only the time of each invitation is kept.
- **d. Messages come from "Safety check-in" and never name the app or a condition.** Subjects start with "Safety check-in:". The only details in them are names the member typed and the plans they choose to share. A unit test checks every message for the app's name and health words.
- **e. Email through Mailpit until a provider is chosen.** The service refuses to start outside development without a real provider, so no real alert is ever swallowed by the test inbox. The provider and SMS come with their own ADR.
- **f. Check-ins.** A member with a contact who agreed starts a check-in due 15 minutes to 24 hours away, with up to 500 characters of plans, and may email those plans to the contact at once. One check-in is open at a time. Checking in closes it; it can be cancelled quietly only before its time. A sweep every 15 seconds alerts the contact for each check-in whose time has passed, once, with the plans and what to do; if the contact was removed it alerts no one. If an alert can't be sent the check-in stays due and the next sweep tries again. Checking in after an alert emails the contact an all-clear. Times in emails use `EMAIL_TIME_ZONE` (default `Africa/Johannesburg`), since members only give times in the web app.
- **g. Personal data stays in place.** The contact's name and address, the member's name and the plans are never logged, never put in events, shown back only as a hint (`t***@example.com`), and deleted with the account.

## Consequences

- A member must set up a contact who agrees before a check-in can alert anyone. The web page says so plainly.
- Until an email provider is picked, date safety works end to end only in development.
- Sending email to people who aren't members needs counsel's review of the wording and of POPIA notice duties before launch.
