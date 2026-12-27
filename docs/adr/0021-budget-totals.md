# 0021: Keep the totals of the ledger with a trigger

- Status: Accepted. The developer was asked on 2026-12-27 and did not object
- Date: 2026-12-27

## Context

Each minute, the control plane compares the budget counters in Redis with the ledger. It summed all entries of the month for this, about half a second for each million. Meanwhile, new events waited. With a large enough ledger, the sum would never have finished in time, and an emptied Redis would have kept admission closed.

## Decision

A table `budget_totals` holds the sum for each month and each tenant, project, and key. A trigger in PostgreSQL adds to it in the same transaction as the entry. The comparison reads the totals. Once a day, a check sums the ledger in full, and repairs a total that is wrong.

## Alternatives considered

- **C# code in the recorder and in corrections.**
- **A materialized view.**
- **A better index, or one partition for each month.**

## Advantages

- Nobody can add an entry without its total: not the recorder, a correction, a person, or an older control plane during an update.
- Reading takes the same time however many entries there are. It depends only on the number of tenants, projects, and keys.
- An event that arrives twice counts once, because the trigger sees only rows that were really added.

## Trade-offs

| Alternative | What it does better | Why we did not choose it |
| --- | --- | --- |
| C# code | All logic in one language | Wrong as soon as an old version runs next to a new one, or somebody forgets it |
| Materialized view | Little code | Each refresh reads everything again |
| Index or partition | No second copy of the data | The sum still grows with the month |

- Adding a batch takes longer. The [measurement](../benchmarks/README.md#running-totals-of-the-ledger) has the numbers.
- Logic in the database is easy to overlook. The entity `BudgetTotal` names the trigger, and this page explains it.
- A correction and a batch can lock the same totals in another order. PostgreSQL then ends one of them. The recorder repeats its batch, and a correction answers 409.

## Implementation

- [The migration](../../control-plane/src/ControlPlane/Data/Migrations/) `BudgetTotals` creates the trigger first, which blocks new entries, and then sums what is there. Both commit together, so no entry is missed or counted twice.
- The trigger runs once for each statement and writes in a fixed order.
- `spent` has the type `numeric`. A 64-bit number could overflow, and then no entry could be stored any more.
- Only the setting `app.ledger`, which the recorder and corrections use, opens the table (row-level security).
- [`TotalsCheck`](../../control-plane/src/ControlPlane/Usage/TotalsCheck.cs) runs one minute after a start and then once a day, for the current and the last month. It adds the difference and does not write the sum, so entries that arrive meanwhile are not lost. A difference raises the alert `BudgetTotalsRepaired`.
- The usage report still reads the ledger.
