# Phase 8b Review Guide

The web console has the other screens now: limits, usage, members, tenants, routing with its versions, the audit log, and the lookup of one request. A person can rename and pause a project, and change the models of a key. The [design](../../architecture/console-and-prompts.md#8b-the-other-screens) says what must stay true.

## What was built

| Screen | Who sees it | What it does |
| --- | --- | --- |
| Limits of a tenant, project, or key | Everyone in the tenant | A platform administrator changes the limits of a tenant. A tenant administrator also changes those of a project or key |
| Usage | Everyone in the tenant | One month, by day and by project, key, model, or deployment |
| Members | Tenant administrator | Add, change the role, remove |
| Tenants | Everybody sees their own. A platform administrator sees all | A platform administrator creates and changes them |
| Routing draft and versions | Platform administrator | Edit the draft, review the changes, publish, and roll back |
| Audit log | Tenant administrator. The platform has its own | Who changed what, value by value |
| Request lookup | Everyone in the tenant | What each attempt of one request was charged |

There are two changes outside the console. The control plane has one new endpoint, `GET /admin/v1/tenants/{tenant}/requests/{request}`. The ledger has one new column, `usage_entries.trace_id`. No Go code changed.

## Workflow

Two people change the same limit:

![Two browsers change one limit, the second gets 412, sees both versions, and decides](../../architecture/images/phase-8b-conflict.png)

## What it looks like

Screenshots of the running console, with the fake provider:

![The limits screen with the budget gate](../../evidence/images/phase-8b-limits.png)

![The usage of one month, by day and by project](../../evidence/images/phase-8b-usage.png)

## Reading order

1. [`RequestEndpoints.cs`](../../../control-plane/src/ControlPlane/Usage/RequestEndpoints.cs): how the rows of the ledger become attempts.
2. The [migration](../../../control-plane/src/ControlPlane/Data/Migrations/20261227141142_RequestTrace.cs), and [`UsageEvent.cs`](../../../control-plane/src/ControlPlane/Usage/UsageEvent.cs): when a trace ID is stored.
3. [`UsageReportTests.cs`](../../../control-plane/tests/ControlPlane.Tests/UsageReportTests.cs) and [`AccessTests.cs`](../../../control-plane/tests/ControlPlane.Tests/AccessTests.cs): the new endpoint, and who may call it.
4. [`saving.ts`](../../../console/src/app/core/saving.ts) and [`changed.ts`](../../../console/src/app/ui/changed.ts): what a form does after `412`.
5. [`limits.ts`](../../../console/src/app/pages/limits.ts) and [`amount.ts`](../../../console/src/app/core/amount.ts): the two versions side by side, and money as whole numbers.
6. [`edit.ts`](../../../console/src/app/pages/edit.ts) and [`tenant-form.ts`](../../../console/src/app/pages/tenant-form.ts): changes that send only touched fields.
7. [`routing.ts`](../../../console/src/app/pages/routing.ts) and [`change-list.ts`](../../../console/src/app/ui/change-list.ts): draft, review, publish, and rollback.
8. [`request.ts`](../../../console/src/app/pages/request.ts), [`usage.ts`](../../../console/src/app/pages/usage.ts), [`members.ts`](../../../console/src/app/pages/members.ts), and [`audit.ts`](../../../console/src/app/pages/audit.ts).
9. [`app.routes.ts`](../../../console/src/app/app.routes.ts) and [`app.ts`](../../../console/src/app/app.ts): the addresses and the menu.

The tests of each screen are next to it, in files that end in `.spec.ts`.

## What must stay true

| Rule | How it is kept |
| --- | --- |
| No access to another tenant (INV-01) | The new endpoint filters by tenant, and is in the access table. A request of another tenant and an unknown one get the same `404` |
| A save never overwrites the work of others without the person knowing | A change of an existing thing names the version it was made from. After `412` the console shows what is there now, keeps what was typed, and waits |
| Nothing is sent again by itself | The second save is a click of the person |
| Nothing is published unseen | Publish and rollback show the changes first, and name the version in force that was seen. If it moved, the changes are shown again |
| Money is a whole number of micro-USD | [`amount.ts`](../../../console/src/app/core/amount.ts) reads typed text without rounding, and refuses what could mean something else |
| The lookup claims no more than the ledger knows | A number without a charge is shown as missing. An unknown ID may also be free of charge, or not recorded yet |

Hidden buttons are only comfort. The server checks each request.

## Try it

```sh
python deploy/compose/up.py
```

Open `http://localhost:18090`, and sign in as in the [guide](../using-tollgate.md#the-same-in-a-browser).

1. Create a tenant. The console opens its limits next. Without a budget it cannot call a model.
2. Open the same limits in two browser windows. Save a different budget in each.
3. Create a project and a key, and call the model as in [step 5 of the guide](../using-tollgate.md#5-call-a-model), with `curl -i`. Copy the header `x-request-id` into **Request lookup** after a few seconds.
4. Open **Usage** and group by model.
5. Open **Tenants**, where the menu of the platform is. In the routing draft, change a price, review, publish, and then go back to the version before.
6. Read the audit log of the tenant, and the one of the platform.

## Questions to check

- You choose **Save mine anyway** on the limits screen. The other person changed `rpm`, and you changed only the budget. What is `rpm` afterwards?
- The same happens when two people edit a project: one renames it, one pauses it. What is different, and why?
- A request had three attempts, and only the second was charged. What does the lookup show?
- Why is the trace ID empty for most requests of a real installation?
- A rollback of the routing is done. What happens to the draft, the keys, and the limits?

## Known limits

- **On the limits screen, "Yours" means the whole form.** It sends all five values, also those you did not touch, and so it replaces the other change. The table marks the rows that differ. Forms for names, status, tenants, and roles send only what was changed.
- Removing a member does not check a version.
- Routing is edited as one text field. The lists beside it jump to a model or a deployment.
- The lookup cannot show an attempt without a charge after the last charged one. Entries from before this change have no trace ID. The trace ID is text to copy, not a link.
- Usage has no CSV download, and no filter by project or model. Only projects are shown by name.
- The tenant list does not show what each tenant spent.
- There is no screen for the list of uncertain costs, or for corrections. These stay in the Admin API.
- People appear by the ID of the sign-in system, or as "You".

What was tested is in the [Phase 8b evidence](../../evidence/phase-8.md#phase-8b).
