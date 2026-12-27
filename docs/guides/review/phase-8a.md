# Phase 8a Review Guide

Tollgate has a web console now. A person signs in with the account of their company, creates a project, issues a key, and revokes it. The [design](../../architecture/console-and-prompts.md) says what must stay true.

## Architecture

![The console, the control plane, the gateway, and the evaluation tool](../../architecture/images/phase-8-architecture.png)

The parts for prompts and evaluation are not built yet.

## Workflow

![Signing in, and one request of the console](../../architecture/images/phase-8a-sign-in.png)

## What it looks like

A screenshot of the running console, with the fake provider:

![The projects of a tenant, with their budgets](../../evidence/images/phase-8a-projects.png)

## Words, if Angular is new to you

| Angular | Close to, for a .NET developer |
| --- | --- |
| Component | A Razor component in Blazor: markup and code in one unit |
| `inject(Api)` | Constructor injection from the service container |
| `signal`, `computed`, `effect` | A property with `INotifyPropertyChanged`, a property that follows others, and a handler for the change |
| `resource` | A `Task` with its states: loading, value, error |
| `input`, `output` | A `[Parameter]` and an `EventCallback` |
| Route | `@page "/tenants/{tenant}"` |

## Reading order

1. [`ConsoleSetup.cs`](../../../control-plane/src/ControlPlane/Console/ConsoleSetup.cs): sign-in, and the files with their security policy.
2. [`SessionHandler.cs`](../../../control-plane/src/ControlPlane/Console/SessionHandler.cs): the session, and why the cookie alone is not enough.
3. The [migration](../../../control-plane/src/ControlPlane/Data/Migrations/20261227130544_Console.cs): what a session, a person, and the cleaner may read.
4. [`SessionTests.cs`](../../../control-plane/tests/ControlPlane.Tests/SessionTests.cs): forged answers, other sites, expiry, and two control planes.
5. [`api.ts`](../../../console/src/app/api/api.ts): how the published contract gives each call its types.
6. [`account.ts`](../../../console/src/app/core/account.ts) and [`app.ts`](../../../console/src/app/app.ts): who is signed in, and what happens when the session ends.
7. [`project.ts`](../../../console/src/app/pages/project.ts) and [`keys.ts`](../../../console/src/app/pages/keys.ts): one screen from the request to the button.
8. [`console.spec.ts`](../../../tests/console/console.spec.ts): what a person does, step by step.

## Try it

```sh
python deploy/compose/up.py
```

Open `http://localhost:18090`. The accounts are in [`dex.yaml`](../../../deploy/compose/dex.yaml), and the password is in `deploy/compose/.console-password`. In the beginning there is no tenant. The [guide](../using-tollgate.md#2-create-a-tenant) creates one.

## Questions to check

- A script of another website sends a request to the Admin API while you are signed in. Which two things stop it?
- Somebody copies the database. Can they use an open session?
- The answer with a new key gets lost. What does the console say, and why does it not try again?
- An administrator is removed from a tenant while their browser is open. When does it stop working?
- A project has spent nothing, but its gate is closed. What are three possible reasons?

What was tested is in the [Phase 8a evidence](../../evidence/phase-8.md#phase-8a).
