# Admin Console Design

- Status: Draft. The screens are drawn, and nothing is built
- Date: 2026-12-24

**These are design mockups, not screenshots of running software.** The console is part of [Phase 8](../../plans/phase-8.md), which has not started. Its first part turns these mockups into design tokens and components in this repository. All names and numbers are sample data.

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

## Questions that the screens raised

| Question | Answer |
| --- | --- |
| Can a rollback restore a revoked key? | No. It copies routing only |
| Do keys have names? | Yes, since Phase 4 |
| When is a change in force? | Routing changes go into a draft and are published on request ([ADR-0010](../../adr/0010-policy-versions.md)). **The mockups do not show this yet.** The draft and publish steps are drawn in Phase 8 |
| Where does the request lookup get the reasons for a routing decision? | The log and the trace have them, the API does not. The [plan of Phase 8](../../plans/phase-8.md#gaps-between-the-mockups-and-the-api) is to show attempts and cost, and the ID of the trace |

## Files

`source/` holds the editable screens in the format of the Claude design canvas. They need its runtime to work, so use `screens/` for viewing.
