# Admin Console Design

- Status: Draft. The screens are drawn, and nothing is built. The drawings of Phase 8 wait for approval
- Date: 2026-12-24

**These are design mockups, not screenshots of running software.** The console is part of [Phase 8](../../plans/phase-8.md), whose [design](../../architecture/console-and-prompts.md) waits for approval. All names and numbers are sample data.

The visual idea is a toll road. A budget is a gate at the end of a lane, and each provider deployment is a lane with its own sign. Tenant administrators see green signs and platform administrators see blue ones, so the current level of access is always visible.

## Tenant administrator

### Projects

Each project is a lane. Spending runs toward the budget gate, which closes when nothing is left.

![Projects mockup](screens/Main.png)

### Project and keys

Budget, limits, and API keys of one project.

![Project and keys mockup](screens/Project.png)

### Issue a key

Every key has a name, allowed models, and an expiry date.

![Issue a key mockup](screens/IssueKey.png)

### Key shown once

The only time the secret is visible.

![Key shown once mockup](screens/KeyIssued.png)

### Revoke a key

States what stops, and when.

![Revoke a key mockup](screens/RevokeKey.png)

### Limits and budget

Moving the gate shows the effect before saving.

![Limits and budget mockup](screens/Limits.png)

### Edit conflict

Someone else saved first. The API returns `412`.

![Edit conflict mockup](screens/LimitsConflict.png)

### Usage

Cost per day, and how sure each figure is.

![Usage mockup](screens/Usage.png)

### First use

No projects yet.

![First use mockup](screens/ProjectsEmpty.png)

## Platform administrator

### Tenants

Data rules and spending of every tenant.

![Tenants mockup](screens/Tenants.png)

### Models and routing

Which tenants can use which deployment, and why not.

![Models and routing mockup](screens/Routing.png)

### Policy versions

The version in force, and earlier ones.

![Policy versions mockup](screens/PolicyVersions.png)

### Roll back

What changes, and who loses access.

![Roll back mockup](screens/RollBack.png)

### Request lookup

Why a request was refused or rerouted.

![Request lookup mockup](screens/RequestLookup.png)

### Audit log

Every administrative change.

![Audit log mockup](screens/AuditLog.png)

## New in Phase 8

Part of the [proposed design](../../architecture/console-and-prompts.md). These are drawings too. Colors, type, and spacing come from [`tokens.css`](tokens.css), which the code will use directly.

### Sign in

The console has no passwords of its own.

![Sign in mockup](screens/SignIn.png)

### No access yet

What a new person sees, with the ID that an administrator needs.

![No access yet mockup](screens/NoAccess.png)

### Members

Who may do what in a tenant.

![Members mockup](screens/Members.png)

### Prompts

Which version is in use, and what it costs.

![Prompts mockup](screens/Prompts.png)

### One prompt

A rollout is traffic on two lanes.

![One prompt mockup](screens/Prompt.png)

### In Vietnamese

The same screen after using the switch.

![In Vietnamese mockup](screens/PromptVietnamese.png)

### Vietnamese, dark

The signs keep their colors at night.

![Vietnamese, dark mockup](screens/PromptVietnameseDark.png)

### Change the share

Says who moves before saving.

![Change the share mockup](screens/PromptRollout.png)

### New version

Variables are found in the text.

![New version mockup](screens/PromptVersion.png)

### Compare evaluations

Which cases got worse comes first.

![Compare evaluations mockup](screens/EvaluationCompare.png)

### Compare evaluations, dark


![Compare evaluations, dark mockup](screens/EvaluationCompareDark.png)

### Edit routing

A draft that the server checks. Requests do not use it yet.

![Edit routing mockup](screens/RoutingDraft.png)

### Publish routing

The changes, and who they reach.

![Publish routing mockup](screens/RoutingPublish.png)

### Request lookup from the ledger

Replaces the first drawing. It shows only what the ledger knows.

![Request lookup from the ledger mockup](screens/RequestLookupLedger.png)

### Components

Every part with its states: normal, hover, focus, not possible, working, loading, empty, and error.

![Components mockup](screens/Components.png)

### Where the first mockups are wrong

| Mockup | What will be built instead |
| --- | --- |
| Projects, project, limits | No money reserved by running requests, because only Redis knows it |
| Project | No "last used" for a key |
| Request lookup | The new drawing |
| Roll back | Only routing and prices, never limits |
| Policy versions, audit log | People appear by their ID, not by email address |

## Questions that the screens raised

| Question | Answer |
| --- | --- |
| Can a rollback restore a revoked key? | No. It copies routing only |
| Do keys have names? | Yes, since Phase 4 |
| When is a change in force? | Routing changes go into a draft and are published on request ([ADR-0010](../../adr/0010-policy-versions.md)). The draft and publish steps are in the drawings of Phase 8 |
| Where does the request lookup get the reasons for a routing decision? | The log and the trace have them, the API does not. The [plan of Phase 8](../../plans/phase-8.md#gaps-between-the-mockups-and-the-api) is to show attempts and cost, and the ID of the trace |

## Files

`phase-8/` holds the drawings of Phase 8 as plain HTML. Open them in a browser. `source/` holds the first screens, editable in the format of the Claude design canvas. They need its runtime to work, so use `screens/` for viewing.
