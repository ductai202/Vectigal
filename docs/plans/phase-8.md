# Phase 8 Plan: Console, Prompts, and Evaluation

- Status: **Direction agreed. The [detailed design](../architecture/console-and-prompts.md) was approved on 2026-12-27.** Where it differs from this plan, the design counts. 8a is merged. 8b is built and in [review](../guides/review/phase-8b.md). 8c and 8d are next
- Date: 2026-12-27
- Order: after Phase 9. The project is presentable without this phase

## Goal

A tenant administrator creates a project, issues and revokes a key, sets a budget, and reads the usage without the API. A prompt version can go to a part of the requests, and can be taken back.

## What must stay true

| Rule | How this phase can break it | Test |
| --- | --- | --- |
| No access to another tenant (INV-01) | New endpoints, and a login that lives in a cookie | Every new endpoint joins the access table that is already a test |
| Another website cannot act for the administrator | The browser sends the cookie by itself | Requests from another origin, and without the special header, are refused |
| A key is shown once | Browser storage, history, or logs keep it | Search storage, addresses, and logs for the key |
| A save never overwrites the work of others | The console hides the `412` | Two browsers edit one limit |
| One request uses one prompt version (new) | A retry picks another version | Fallback during a rollout. The ledger shows one version |
| Prompt text and variables stay out of logs (INV-10) | Templates pass through both services | The existing canary scan, with templates and variables |

## Architecture

```mermaid
flowchart LR
    admin([Administrator]) --> console["Console<br/>Angular"]
    subgraph cp[Control plane, one address]
        console -->|"cookie + header"| api[Admin API]
        session[Login and session] --- api
    end
    session <-->|"OIDC"| idp[Identity provider]
    api --> pg[(PostgreSQL)]
    api -->|"snapshot with prompt versions"| gw[Gateway]
    app([Application]) -->|"prompt id + variables"| gw
    eval["Evaluation tool<br/>uses a normal API key"] --> gw
    eval -->|"scores only"| api
```

## Four parts

### 8a: Design handoff, login, projects, and keys

- Design tokens, components with all states (hover, focus, disabled, loading, error), and rules for small screens. The [mockups](../design/console/README.md) give the direction.
- Login with OIDC. The control plane keeps the session, nobody keeps the tokens, and the browser gets only a cookie. [RFC 10017](https://www.rfc-editor.org/rfc/rfc10017) strongly recommends this for business applications.
- Screens: projects, one project, issue a key, show it once, revoke it.

### 8b: The other screens

- Tenant: limits and budget, usage, members. Platform: tenants, routing draft and publish, versions and rollback, audit log, costs that are uncertain.
- Built, except a screen for uncertain costs and their corrections, which stay in the Admin API.

### 8c: Prompt registry

- Prompts belong to a project. A version never changes. Each has an owner, a history, and an environment.
- A rollout gives a percentage of requests to a new version. Taking it back is one step, and reaches the gateway like any other policy.
- The ledger records the version, so cost can be compared.

### 8d: Evaluation

- A command-line tool sends a test set through the gateway with a normal key, so limits and budgets apply. It stores scores, cost, and latency, but no answers.
- Checks with a clear result: exact text, valid JSON for a schema, correct tool call, latency, and cost. It compares two models or two prompt versions.
- An optional score from a model is shown apart, with its limits, and never decides pass or fail.

## Gaps between the mockups and the API

| Mockup | Missing today | Plan |
| --- | --- | --- |
| Start page | A tenant administrator cannot ask which tenants they belong to | New endpoint for the own account |
| Routing | The mockup has no draft and publish step | Draw it in 8a |
| Request lookup | Routing reasons exist only in logs and traces | Show attempts and cost from the ledger, and give the trace ID. The reasons stay in the trace |

## Small choices, already made

| Topic | Choice | Why |
| --- | --- | --- |
| Framework | Angular 22 | Current version, supported until June 2027, then security fixes until June 2028 |
| Where it runs | The control plane serves the files | One address, so the cookie stays strict and no CORS is needed |
| Components | Angular CDK for behavior, own styles from the tokens | Keyboard and screen reader support, without the look of a finished library |
| API types | Generated from the OpenAPI file | A change of the API breaks the build, not the user |
| Tests | Component tests, and Playwright against the real control plane | Includes keyboard use and an accessibility scan |
| Evaluation jobs | No message broker, and no stored API keys | A tool that a person or CI starts needs neither |

Angular 22 needs Node.js 22.22, 24.15, or 26. This machine has 23.9, so the build runs in Docker or with a second Node.js version.

## Decisions for the developer

1. **Where the design lives. Decided: tokens and a component catalogue in the repository.** Nothing leaves the machine before a push, and the code uses the tokens directly. The other choice was Figma, which designers expect, but which stores the design outside.
2. **Identity provider for development. Decided: A.** It already runs in the local cluster of Phase 9.
   - A (recommended): Dex. The image is about 50 MB. It proves real OIDC, but has no user management.
   - B: Keycloak. Better known and complete, but plan for about 1.25 GB of memory.
3. **Separate login systems per tenant (FR-25). Decided: A.**
   - A (recommended): one trusted issuer, and that system connects the login of each company. Tollgate stays as it is.
   - B: Tollgate trusts several issuers. More control, but more security code and tests.
4. **How an application uses a prompt. Decided: it sends the prompt ID and the variables, and the gateway builds the messages.** Rollout and rollback need no change in the application. The cost is a field that OpenAI does not have in chat completions. The other choice was to fetch the prompt from the control plane, which applications would then need to run.
5. **How much of this phase. Decided: all four parts.**

## Open risks

- This is the largest phase so far. Prompts change the snapshot, the API, and the ledger at the same time.
- Variables come from users, so a prompt can still be tricked. The registry does not prevent that.
- Small test sets show clear mistakes, not small differences in quality.
