# Budget totals repaired

A total in the PostgreSQL table `budget_totals` was not the sum of its ledger entries. The control plane has already repaired it. A trigger keeps both equal in the same transaction, so this must not happen. Treat it as a defect, or as a change by hand.

This is not [Budget counters repaired or lost](budget-counters-repaired.md), which is about Redis and can happen in a failover.

## What clients notice

Usually nothing. Until the repair, budgets were compared with a wrong total. A total that was too low let clients pass their budget, one that was too high refused them with `429` too early. Usage reports were right, because they read the ledger.

## Check first

1. `docker logs --since 25h tollgate-full-control-plane-1 2>&1 | grep 'budget totals did not match'`
   It says how many were wrong. The check runs one minute after a start and then once a day, so the cause can be a day old.
2. Is the trigger there and switched on? `O` means yes:

   ```sh
   docker exec tollgate-full-postgres-1 psql -U postgres -d tollgate -Atc \
     "SELECT tgname, tgenabled FROM pg_trigger WHERE tgname = 'add_to_budget_totals'"
   ```

3. Was the database restored, copied, or changed by hand in the last day? `session_replication_role = replica` and `ALTER TABLE ... DISABLE TRIGGER` switch the trigger off.

## Causes and what to do

| You see | Cause | Do |
| --- | --- | --- |
| No trigger, or `D` | Someone removed it or switched it off | Switch it on: `ALTER TABLE usage_entries ENABLE TRIGGER add_to_budget_totals`. If it is gone, run the migration of the release on an empty database and compare |
| Entries were added by hand or by a restore | The trigger did not run for them | Nothing, the total is right now |
| Neither | A defect | Keep the log and a copy of the two tables, and report it |

## What not to do

- Do not edit `budget_totals` by hand. The next check would change it back, and raise this alert again.
- Do not remove entries from the ledger to make the numbers equal. The ledger is what counts.

## Afterwards

Restart the control plane, or wait a day. After the next check no new message appears. The check looks at this month and the last one. Older months have no budget any more.
