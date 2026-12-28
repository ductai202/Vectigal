# Phase 8 Design: Console, Prompts, and Evaluation

- Status: Approved on 2026-12-27. Parts 8a and 8b are built and merged. Part 8c is built and in review. Part 8d is a design
- Date: 2026-12-27
- Decided by the developer on 2026-12-27: all four parts, the gateway builds the messages, the design lives in this repository, Dex for development, Playwright on the developer's machine and in CI, English and Vietnamese, and a light, dark, and automatic look

Related: [Plan](../plans/phase-8.md) · [Screens](../design/console/README.md) · [ADR-0024](../adr/0024-console-sign-in.md) · [ADR-0025](../adr/0025-prompt-registry.md) · [ADR-0026](../adr/0026-evaluation.md)

## Why

Today every administrative task is an API call. A tenant administrator should be able to create a project, issue and revoke a key, set a budget, and read the usage in a browser. Prompts live in the code of each application, so changing one needs a release, and nobody can say which version caused which cost.

## Four parts

Each part is one pull request, merged when CI is green.

| Part | Delivers | Finished when |
| --- | --- | --- |
| **8a. Sign-in and keys** | Sign-in through OIDC, sessions, tokens and components, projects, keys | In a browser: sign in, create a project, issue a key, call a model with it, revoke it, and see the call refused |
| **8b. Other screens** | Limits, usage, members, tenants, routing, versions, audit log, request lookup | Two browsers edit one limit, and the second sees the conflict. Routing is published and rolled back |
| **8c. Prompts** | Versions, environments, rollout by percentage, rollback, prompt in the ledger | 20% of requests use a new version, a fallback keeps the version, and a rollback reaches a running gateway |
| **8d. Evaluation** | A command-line tool, stored scores, comparison | A worse prompt is found by the comparison, and the tool ends with an error |

**Not in this phase:** a form for each routing field, editing test sets in the console, scheduled evaluations, prompts shared by several projects, SAML, and login systems per tenant.

## Architecture

![The console, the control plane, the gateway, and the evaluation tool](images/phase-8-architecture.png)

The console is a set of static files that the control plane serves. It has no server of its own. The gateway still never calls the control plane during a request.

## What must stay true

| ID | Rule | How this phase can break it | Test |
| --- | --- | --- | --- |
| INV-01 | No access to another tenant | New endpoints, and a list of a person's own tenants | Every new endpoint joins the access table. Direct SQL as the application's role |
| INV-03 | A revoked key never works | A prompt or its rollback changes a snapshot | A revocation stays after a prompt rollback |
| INV-10 | No key or prompt content in logs, traces, metrics, or audit | Templates pass through both services, and variables hold customer data | Canary strings in a template and in a variable, then a scan |
| INV-11 | A field is honored or rejected | `prompt` is a field that OpenAI does not have here | The contract test of the field list |
| INV-12 | No provider call without a reservation | The estimate forgets the text that the gateway adds | The reservation covers the built messages |
| **INV-15** (new) | One request uses one prompt version, in every attempt | A retry or a new snapshot picks another one | A fallback during a rollout. The ledger shows one version |
| **INV-16** (new) | Another website cannot act for a signed-in administrator | The browser sends the cookie by itself | Requests without the header, from another origin, and for every method that writes |
| **INV-17** (new) | A published prompt version never changes | An update in place | Direct SQL as the application's role |

## 8a. Sign-in and sessions

![Signing in, and one request of the console](images/phase-8a-sign-in.png)

1. The control plane is the OIDC client: authorization code with PKCE, `state`, and `nonce`. [RFC 10017](https://www.rfc-editor.org/rfc/rfc10017) recommends this pattern for business applications.
2. **No token is kept.** The control plane reads issuer, subject, and display name from the ID token, and throws the tokens away. It never calls another service for the user, so it needs none.
3. A session is a row in PostgreSQL. The browser gets a random ID, and the table holds only its SHA-256.
4. A session ends after 30 minutes without a request, after 8 hours in any case, and on signing out.
5. The cookie is `__Host-tollgate`: `HttpOnly`, `Secure`, `SameSite=Strict`. A browser may not send it on the first page after the identity provider. So the page and its files need no session, and the console asks `/me` itself.
6. `/admin/v1/*` and `POST /signout` need the header `X-Tollgate-Console: 1` if the caller comes with a cookie. A foreign page cannot send it without a CORS permission, and there is none. Pages, files, and `/signin` do not need it.
   The cookies for `state`, `nonce`, and PKCE live for 10 minutes, with `SameSite=Lax`, because the provider sends the browser back with a `GET` (`response_mode=query`).
7. A request with an `Authorization` header is judged by its token alone. The API for scripts does not change.
8. Roles are read from the database for each request, as before. Removing a member works at once, also in an open browser.
9. Without the settings for sign-in there is no console, and its addresses give 401, like every unknown address. Another setting is the public address, because a proxy may end TLS. An existing installation does not change by updating.
10. `GET /admin/v1/me` gives the caller's name, subject, platform right, and tenants. It needs a third kind of access rule, "own account".
11. A person without a tenant sees their own subject, to send to an administrator.
12. A new key lives only in the memory of one page. It is never in an address, in browser storage, or in a log.
13. The page has a strict Content Security Policy: only own files for scripts, styles, and fonts, and no frames. Nothing may stand in the page itself, so all styles are in one file, and no nonce is needed.

### Language and look

- **English and Vietnamese.** The first visit follows the browser, and a switch changes it at once, without losing what was typed in a form.
- The texts are two typed lists in TypeScript. A text that is missing in one language stops the build.
- Dates, numbers, and money follow the language. Times are always in UTC, and money is always in US dollars.
- Not translated: names that people chose, IDs, words of the API such as `production`, and the detailed messages of the server about a routing document.
- **Light, dark, and automatic.** Automatic is the default and follows the device, also while the page is open. The page never flashes in the wrong look when it opens.
- Both choices are kept in the browser. Nothing else is.
- Every pair of text and background has at least the contrast of WCAG AA in both looks. The tokens in [`tokens.css`](../../console/src/tokens.css) were checked with a calculation.

### Endpoints

| Endpoint | Who |
| --- | --- |
| `GET /signin`, `GET /signin/callback`, `POST /signout` | Anyone, but only for the own session |
| `GET /admin/v1/me` | Any signed-in person |
| `GET /admin/v1/tenants/{t}/overview`: projects with budget, cost of this month, and number of active keys | Tenant viewer |

### Tables and rights

| Table | Written by | Row-level security | Removed |
| --- | --- | --- | --- |
| `sessions`: hash, issuer, subject, display name, created, last seen | The sign-in code, with plain SQL in its own short transaction. No audit event, because it changes no policy. "Last seen" is written at most once a minute | Only the row whose hash is in the setting `app.session` | On signing out, and by an hourly job, which may only delete expired rows |
| `data_protection_keys` | The framework | Only while the setting `app.data_protection` is on. The keys protect only the short-lived cookies of signing in, and open no session | Never. There is about one new row in 90 days |

For `/me`, the setting `app.caller` opens `SELECT` on the memberships with this issuer and subject, and on the names of those tenants. Nothing else.

**One rule for the identity provider:** a person must have the same subject in the console and in tokens for the API. Some providers, such as Entra ID, give each client its own. Then both need the same client.

### Failure modes

| Failure | Required behavior | Test |
| --- | --- | --- |
| The page is loaded again, or opened from the identity provider | It works, and the person is still signed in | Playwright |
| Callback with a wrong or missing `state`, `nonce`, or signature | No session | Table test with an identity provider in the test process |
| `return` address that leads to another site | Ignored. The start page opens | `//evil.example`, `https:`, and backslashes |
| Session ends while a form is open | The form stays, and asks to sign in again in a new tab | Playwright |
| Two control planes | A session works on both. Data-protection keys are in the database | Two processes, one database |
| Somebody reads the database | No usable session ID, and the data-protection keys alone open nothing | Forge a cookie with the stored keys: 401 |
| Identity provider is down | Signing in fails with a clear page. Open sessions go on | Stop Dex |
| Person is disabled at the identity provider | **Access lasts up to 8 hours.** Removing the member ends it at once | Documented |
| Response with a new key is lost | As in Phase 4: The console says to revoke the key and issue another | Playwright |

## 8b. The other screens

![Two browsers change one limit, the second gets 412, sees both versions, and decides](images/phase-8b-conflict.png)

| Screen | API before 8b | Added |
| --- | --- | --- |
| Limits, conflict, usage, members, tenants, versions, rollback, audit log | Complete | Nothing |
| Project edit, models of a key | Complete | Nothing |
| Routing | Draft, changes, publish | Nothing |
| Request lookup | Reasons are only in logs and traces | `GET /admin/v1/tenants/{t}/requests/{id}` for viewers: charged attempts, cost, versions, and trace ID. The ledger has a column `trace_id`, which is empty if the trace was not kept |

The request lookup lives below a tenant, at `/tenants/{t}/requests`, and not in a menu of the platform. The ledger is read for one tenant at a time.

Rules:

- **`412` is always shown.** The form keeps what was typed, shows what is there now, and never sends again by itself.
  - On the limits screen the person chooses "Theirs" or "Yours". "Theirs" sends nothing. "Yours" sends the whole form, all five values, with the new version.
  - Edits of names, status, and tenants send only the touched fields. So the change of another person to the other fields stays.
- **Routing is edited as a document,** in one text field, with the errors of the server, and the list of changes before publishing. Lists of models and deployments jump to their part of the text. A form for about 20 fields per deployment would be most of the work of this part, for a few people.
- Money is a whole number of micro-USD in the code. Only the last step makes text of it.
- What the server does not know is not shown. So these parts of the first mockups are left out: **money reserved by running requests**, which exists only in Redis, and **last use of a key**, which would need a query over the ledger for each key. People appear by the ID of the sign-in system, or as "You", because no names are stored.
- Also left out: a CSV download of usage, filters by project and model in usage, and the money spent by each tenant in the tenant list. There is no screen for the list of uncertain costs or for corrections.
- **An attempt without a charge is not in the ledger.** The lookup shows that its number is missing, and points to the trace. One after the last charged attempt cannot be seen, and the screen says so. If nothing was charged, there is no row at all. Then it says that nothing was charged, it is not recorded yet, or there is no such request in this tenant.

## 8c. Prompts

![A request with a prompt, from the ID to the ledger](images/phase-8c-prompt.png)

### How an application uses one

```json
{
  "model": "chat-default",
  "prompt": {
    "id": "support-reply",
    "environment": "production",
    "variables": { "customer_name": "Kim", "product": "Router X" },
    "rollout_key": "conversation-8841"
  },
  "messages": [{ "role": "user", "content": "It does not start." }]
}
```

The messages of the prompt come first, then those of the request, which may be `[]`. The response header `x-tollgate-prompt-version` names the version.

### Rules

1. A prompt belongs to a project and has a name, a description, and an owner. The owner is a team or a person as text, and gives no rights.
2. A version holds messages with roles and the names of its variables. It gets the next number and **never changes**. Versions are not deleted.
3. There are three environments: `development`, `staging`, and `production`. Each is **not in use**, or has a stable version, and during a rollout also a new version with 0 to 99%. Without `environment`, a request means `production`.
4. **Raising the share moves nobody back.** The gateway hashes prompt, environment, new version, and `rollout_key` into one of 10,000 buckets. Lowering the share, or starting another new version, does move people. For some seconds after a change, gateways can differ. Without a `rollout_key`, each request is a new draw.
5. The version is chosen once, when the request starts (INV-15).
6. A template knows only `{{name}}`. There are no conditions, loops, or functions. Values are inserted once, and are not read as a template again.
7. A missing, unknown, or non-text variable gives `400`. The error names the variable, never its value.
8. A prompt of another project, an unknown one, and one without a version in this environment give the same `404 prompt_not_found`.
   A template may use the roles `system`, `developer`, `user`, and `assistant`. If a `user` or `assistant` message is followed by a system message of the application, only some models allow it. The console warns when such a version is saved.
9. The messages are built before all other checks. The built request passes the same checks as any other: roles, capabilities, context size, limits, and reservation.
10. **Every change names the whole new state:** stable version, new version, and percentage. "Roll back to version 7" sets version 7 as stable and no new version. "The state before" would be wrong: after 10% and then 50%, that is still 10%. Doing it twice changes nothing. A change needs `If-Match`, writes an audit event, and raises the policy version. A rollback of the *routing* does not touch prompts.
11. Audit events hold version numbers and a hash of the content, not the text.
12. Usage events and the ledger get `prompt_id` and `prompt_version`. Usage can be grouped by them. They are in the log and the trace, but are no labels of a metric.

### Sizes

A snapshot goes to every gateway, and one larger than 32 MiB is refused as a whole. **Then a single tenant could stop the policy of all others.** So:

| What | Most |
| --- | --- |
| Text of one version, in UTF-8 | 32 KiB. The endpoint accepts 256 KiB, because JSON can make text larger |
| Messages, variables in one version | 20, 50 |
| Prompts in a project | 200 |
| Versions in use, per tenant | 1 MiB |
| Versions in use, all tenants | 16 MiB. A new rollout then gives 409, and everything in use goes on |
| Messages after inserting the variables | 2 MiB, like a body without a prompt |

- **Counted are the bytes in the snapshot, not the text.** Today's JSON settings write a letter such as `ế` with six characters. In a measurement, Vietnamese text grew by 1.6 times and markup by 2.9 times. The snapshot gets settings that write such letters directly, and a test fills the limit with the worst text.
- A version counts once for its prompt, also if two environments use it. Disabled tenants and projects still count, so enabling them cannot fail.
- The total is a number in the one row that every policy change already locks. A change of a rollout locks it first, then checks both limits, and then writes. So it needs no look into other tenants, and two changes at the same time cannot pass the limit together.
- **A prompt that a gateway cannot read is switched off alone,** with `503` for this prompt and an error in the log, like a deployment with a wrong host today. The rest of the policy goes on.
- Taking a prompt out of use frees its bytes.

### Tables

| Table | Key columns | Constraints |
| --- | --- | --- |
| `prompts` | `tenant_id`, `project_id`, `id`, `name`, `description`, `owner`, `row_version` | `UNIQUE (project_id, name)` |
| `prompt_versions` | `prompt_id`, `version`, `messages`, `variables`, `note`, author, `created_at` | `PK (prompt_id, version)`. Insert and select only |
| `prompt_rollouts` | `prompt_id`, `environment`, `sequence`, `stable_version`, `new_version`, `percent`, author, `created_at` | The highest `sequence` is in force. No stable version means not in use. Insert and select only |

All have `tenant_id` and the same row-level security as projects. The compiler gets a policy for reading them. Without it, every prompt would be missing from the snapshot and nothing would say why, so a test compiles one.

### Updating and going back

1. **Forward:** update all control planes and gateways, then use the first prompt. The new fields are sent only when a prompt is used.
2. **Back:** take all prompts out of use, wait until every gateway has that policy, all running requests have ended, and the usage events are in the ledger. Only then install the old version.

**An old control plane does not understand a usage event with a prompt.** It puts it aside in `usage_rejects`, so the cost would be missing from the ledger. `upgrade.py` plays both ways and compares the ledger with the requests.

### Failure modes

| Failure | Required behavior | Test |
| --- | --- | --- |
| Retry or fallback during a rollout | Same version, same messages | Fake providers compare what they received |
| New snapshot during a request | The request keeps its version | Swap inside the provider call |
| 1 MiB variable, used 1,000 times in a template | `413` before any memory is used for it | The size is computed first |
| Variable that contains `{{other}}` | Sent as text | Unit test |
| Go and .NET read a template differently | Unlikely, because both test the same examples. If it happens, only this prompt stops | Shared examples in `contracts/prompts`, and one invalid prompt in a snapshot |
| Old gateway gets a snapshot with prompts | It refuses it, and stops after 15 minutes. So the order above is needed | `upgrade.py` |
| Two administrators change one rollout | One gets `412` | Concurrent requests |
| Rollback after 10% and 50%, after the new version became stable, and twice | Always exactly the named version | Test for each |
| Prompt text tries to override the instructions | **Not prevented.** Variables stay inside their message and cannot add a role | Documented |

## 8d. Evaluation

![An evaluation run](images/phase-8d-evaluation.png)

1. `tollgate-eval` is a small Go program. It reads a test set, which is a file in the application's own repository, and calls the gateway with a normal API key. Limits and budgets apply, and the runs are in the ledger.
2. A new prompt version is tested by putting it into `staging`. There is no way to call a version that is not in use.
3. The checks have a clear result: exact text, contained text, JSON that fits a schema, the right tool with the right arguments, the longest latency, and the finish reason.
4. `--repeat` asks each question several times, because answers vary.
5. The result is a file with the ID of each case, its checks, latency, the IDs of all its requests, and the prompt version. **It has no questions and no answers.** The tool can show answers on the screen of the person who runs it.
6. The file is stored with the console, or by the tool with a token from the identity provider. The tool never asks for a password.
7. **The control plane takes the cost from the ledger,** by request ID, and not from the file. It does so each time the run is shown, with all corrections, and says for how many requests it found a cost.
8. Two runs can be compared only if the hash of the test set is the same. The comparison lists the cases that got worse. `--baseline` ends with an error if there is one, so CI can stop.
9. A score from a model is optional, shown apart, and **never decides pass or fail**. It costs money, varies, and prefers some styles.

At most 3,000 answers in one run, for example 1,000 cases asked three times, and 1 MiB for the result.

The table `evaluations` holds tenant, project, name and hash of the test set, model, prompt and version, uploader, time, and the results as one document. It has the same row-level security as projects. The application can insert and read, but not change. Storing a run writes an audit event. Nothing deletes runs yet, like the ledger.

| Endpoint | Who |
| --- | --- |
| `POST /admin/v1/tenants/{t}/projects/{p}/evaluations` | Tenant administrator |
| `GET …/evaluations`, `…/evaluations/{e}`, `…/evaluations/{e}/compare/{other}` | Tenant viewer |

| Failure | Required behavior | Test |
| --- | --- | --- |
| A limit stops the run | The tool waits as `retry-after` says. The budget stops it, and the run is marked as incomplete | Small limits |
| An answer fails for a technical reason | "Error", not "failed". The comparison shows it apart | Fake provider |
| Result of another tenant's request IDs | No cost is shown for them | Access test |
| Somebody uploads false scores | **Possible.** The uploader's name is on the run | Documented |

## Technology

| Choice | Why | Alternative not chosen |
| --- | --- | --- |
| Angular 22, served by the control plane | The brief asks for Angular. One address, so a strict cookie and no CORS | A separate web server: one more image, and cookies across addresses |
| The dialog of the browser, and own styles from the [tokens](../../console/src/tokens.css) | It keeps the focus inside by itself, and tests with the keyboard and axe check the rest | Angular CDK: was planned, but nothing needed it. Angular Material: complete, but it looks like Angular Material |
| Own typed lists of texts, and `Intl` for dates and numbers | Two languages, changed while the page is open | Angular's own translation: one build for each language, and changing it loads the page again. A library: one more dependency for one small service |
| Types generated from `admin.v1.json` | A changed API breaks the build | Types by hand |
| Component tests, and Playwright **on this machine and in CI** | A broken flow in the browser stops a pull request | Only on this machine: CI would not notice |
| Playwright with the installed Chrome, here and on the CI machine | No browser to download | Its own three browsers |
| Evaluation tool in Go | One file without a runtime, and the schema library is already in use | .NET: needs a new package for schemas |

Node.js 24 comes in the build image. For Playwright, a second copy goes to `F:\Tools\tollgate`, because the installed 23.9 is too old for Angular 22.

In CI, Playwright is a job of its own, so it runs beside the other tests. It uses only the fake provider and test accounts of Dex. When a test fails, its screenshots and trace are kept for 7 days.

## Playwright runs

One command starts the control plane, PostgreSQL, Redis, the gateway, the fake provider, and Dex, and then runs:

1. Sign in, create a project, issue a key, call the gateway, revoke, call again.
2. The key is not in any address, storage, or log.
3. Two browsers edit one limit.
4. Edit, publish, and roll back routing.
5. Roll out a prompt to 20%, then roll back.
6. Upload two evaluations and compare them.
7. A viewer sees no button that would be refused, and the API refuses it too.
8. Every screen: keyboard only, 360 pixels wide, and an accessibility scan with axe, in both languages and both looks.

## Choices to check while reading

| Question | Choice |
| --- | --- |
| Does a prompt also choose the model? | No. The request does, so permissions for models stay in one place |
| May viewers read prompt text? | Yes. Changing it needs a tenant administrator |
| Who may use a prompt? | Every key of the project, in every environment |
| On a phone, where is the menu? | Behind one button, not as tall as in the drawings |
| Can the display name be stored? | Yes, in the session only. It is deleted with it |

## Known limits after Phase 8

- A stolen session cookie works until the session ends.
- Signing out ends the session here, and not at the identity provider. On a shared computer, the next person can get in with one click.
- The first sign-in system is one for all tenants. That system has to connect the login of each company (FR-25).
- Small test sets show clear mistakes, not small differences in quality.
