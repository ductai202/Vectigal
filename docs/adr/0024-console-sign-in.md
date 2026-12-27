# 0024: Keep the console's session on the server, and no tokens anywhere

- Status: Proposed, as part of the [Phase 8 design](../architecture/console-and-prompts.md)
- Date: 2026-12-27

## Context

The console runs in a browser. The Admin API accepts tokens of one OIDC issuer ([ADR-0009](0009-administrator-access.md)). A token in a browser can be stolen by any script on the page, and it can issue API keys.

## Decision

- The control plane signs the person in with the authorization code flow and PKCE.
- It keeps issuer, subject, and display name in a session row, and throws the tokens away.
- The browser gets a random session ID in a `__Host-` cookie with `HttpOnly`, `Secure`, and `SameSite=Strict`. The database holds only its hash.
- A request to the Admin API with the cookie also needs the header `X-Tollgate-Console`.
- The control plane serves the files of the console, so there is one address and no CORS.

## Alternatives considered

- **Tokens in the browser.**
- **A session in an encrypted cookie, without a table.**
- **A separate server for the console.**

## Advantages

- A script that runs on the page can misuse the open session, but cannot take a token away and use it elsewhere.
- Signing out and expiry work at once, on every control plane.
- A copy of the database opens no session.
- Scripts keep using tokens, and nothing changes for them.
- No second service to run, scale, and secure.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| Tokens in the browser | No sessions, and no cookies to protect | A stolen token works from anywhere until it expires |
| Encrypted cookie only | No database read, and no cleaning up | It cannot be ended early, and whoever has the encryption keys can make one for any person |
| Separate server | The console can be released alone | One more image, and cookies or tokens between two addresses |

Costs that we accept:

- One more database read for each request of the console, and a write once a minute.
- The identity provider must give a person the same subject in the console and for API tokens.
- A person who is disabled at the identity provider keeps access for up to 8 hours. Removing the member works at once.
- The console and the API are released together.

## Implementation

Designed, not built. It is part 8a of the [design](../architecture/console-and-prompts.md#8a-sign-in-and-sessions).

## Consequences

- Data-protection keys must be shared by all control planes. They are stored in PostgreSQL.
- `GET /admin/v1/me` needs a new kind of access rule, because it belongs to no tenant.
