---
date: 2026-12-23 00:00:00 +0100
title: "Idempotent projectors: what to do with two events on the same date"
topic: "Event sourcing"
summary: "Idempotent projectors in PostgreSQL: full SQL, counters and caveats."
ref: projectors-ref
tags: [event-sourcing, sql, postgresql]
---

> **TL;DR:** a projector is idempotent if reapplying an event changes nothing, and deterministic if the final state doesn't depend on arrival order. You can get both in a single PostgreSQL transaction with a tuple guard `(occurred_at, sequence_num, event_id)`. But breaking ties by `event_id` only guarantees convergence, not that the right event wins.

## Context

A broker with *at-least-once* delivery can duplicate messages and, across partitions, reorder them too. The projector that builds a current-state projection (here, `order_projections`) has to tolerate that: the same event twice, an old event arriving late, or two events with the same `occurred_at`.

## The problem

The naive guard to tell whether an event is newer than the one we already have is to compare dates:

```sql
WHERE order_projections.last_occurred_at < EXCLUDED.last_occurred_at
```

With two events on the same date, the strict comparison rejects the second one, whichever it is. The first to arrive wins, and arrival order isn't stable. If you rebuild the projection from scratch (replay), you can end up with a different state than before. A projection must be reproducible: the same event log must always give the same state.

## The solution

Three pieces: deduplicate by `event_id`, compare a full ordering key instead of a single date, and do it all in one transaction.

### Schema

```sql
CREATE TABLE order_projections (
    order_id          UUID PRIMARY KEY,
    status            TEXT NOT NULL,
    total_cents       INTEGER NOT NULL,
    last_occurred_at  TIMESTAMPTZ NOT NULL,
    last_sequence     BIGINT NOT NULL,
    last_event_id     UUID NOT NULL
);

-- Events already seen by the projector (deduplication and audit)
CREATE TABLE processed_events (
    event_id      UUID PRIMARY KEY,
    order_id      UUID NOT NULL,
    occurred_at   TIMESTAMPTZ NOT NULL,
    sequence_num  BIGINT NOT NULL,
    applied       BOOLEAN NOT NULL, -- TRUE if it modified the projection
    processed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`applied = FALSE` lets you tell apart, in the logs, an exact duplicate (which never even gets inserted) from a different event that lost: it was older, or it lost the tie-break.

### The projector

For each event, `$1 event_id`, `$2 order_id`, `$3 status`, `$4 total_cents`, `$5 occurred_at` and `$6 sequence_num` come in.

```sql
BEGIN;

-- 1) Deduplication
INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $5, $6, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- If no row comes back, it was a duplicate: the application ROLLBACKs and stops here.

-- 2) Projection: only the event with the greatest ordering key wins
WITH upsert_proj AS (
    INSERT INTO order_projections (
        order_id, status, total_cents,
        last_occurred_at, last_sequence, last_event_id
    )
    VALUES ($2, $3, $4, $5, $6, $1)
    ON CONFLICT (order_id) DO UPDATE
    SET
        status           = EXCLUDED.status,
        total_cents      = EXCLUDED.total_cents,
        last_occurred_at = EXCLUDED.last_occurred_at,
        last_sequence    = EXCLUDED.last_sequence,
        last_event_id    = EXCLUDED.last_event_id
    WHERE (
        order_projections.last_occurred_at,
        order_projections.last_sequence,
        order_projections.last_event_id
    ) < (
        EXCLUDED.last_occurred_at,
        EXCLUDED.last_sequence,
        EXCLUDED.last_event_id
    )
    RETURNING order_id
)
-- 3) Mark whether the event was really applied
UPDATE processed_events
SET applied = TRUE
WHERE event_id = $1
  AND EXISTS (SELECT 1 FROM upsert_proj);

COMMIT;
```

Two things to keep in mind:

- **Steps 1 and 2 must be separate statements.** If you merge them into one CTE, the final `UPDATE` doesn't see the row the CTE has just inserted (they share a snapshot) and `applied` never becomes `TRUE`. Checked on PostgreSQL 16.
- **Tuple comparison goes left to right.** It only looks at the second field if the first one ties, and at the third if the first two tie.

### What happens in each case

1. **Same event retried.** Step 1 returns no row and the application stops. It's idempotent.
2. **Same `occurred_at`, different `sequence_num`.** The higher `sequence_num` wins.
3. **Same `occurred_at` and same `sequence_num`.** `event_id` breaks the tie. Tested with both arrival orders: the same one always wins.
4. **An old event arriving late.** It's inserted into `processed_events` with `applied = FALSE` and the projection doesn't change.

## Which ordering key to pick

This is where it's easiest to go wrong.

- **If the events belong to the same aggregate, order by the aggregate version** (a number that grows one by one within its *stream*) and leave `occurred_at` out. Each producer's clock isn't reliable, and clock *skew* between machines can put events in the wrong order.
- **`sequence_num` has to be comparable.** A broker offset doesn't work as a global order: it only makes sense within a partition. If two events of the same order go through different partitions, their offsets can't be compared.
- **You only need the full tuple when there's no per-aggregate order**, for example because there are several sources with no common order.
- **Breaking ties by `event_id` is deterministic, not correct.** With UUID v4 it picks an arbitrary winner. Every node ends up in the same state, but that state may not be the one the business expected. If two events really tie, ask yourself whether you've missed a domain ordering.

## Trade-offs

- **Pros:** it converges whether events arrive out of order or duplicated, and a replay rebuilds exactly the same state.
- **Cons:** the guard drops old events. It's only safe if **every event carries the full state** (here `status` and `total_cents` always travel together). If an event is partial, discarding an old one can lose the part that only it carried.
- **`processed_events` is redundant for this projection.** Since `<` is strict, reapplying the same event changes nothing even without dedup. The table is useful for audit and essential for counters. By the way, it grows without bound: plan its retention or partitioning.
- **Counters and aggregations.** If the projector does `total = total + delta`, the `<` guard doesn't work: an old event still has to be added. The key here is that the insert into `processed_events` and the sum happen in the same statement:

```sql
WITH new_event AS (
    INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
    VALUES ($1, $2, $4, $5, TRUE)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING order_id
)
INSERT INTO order_stats (order_id, total_cents)
SELECT order_id, $3 FROM new_event
ON CONFLICT (order_id) DO UPDATE
SET total_cents = order_stats.total_cents + EXCLUDED.total_cents;
```

A retry returns no row in `new_event`, so it adds nothing (checked: 50, a duplicate 50 and 25 give 75). This only holds if the deltas commute; if order matters, you still need an ordering guard.

- **Concurrency.** `ON CONFLICT (order_id) DO UPDATE` serialises writes on the same row and re-evaluates the `WHERE` against the latest version, so the guard is safe. But you can get a deadlock or a serialisation error: retry the transaction on codes `40P01` and `40001`.
- **Acknowledge the offset after the `COMMIT`.** All of this exists because the broker may resend. If you acknowledge the offset earlier and the projector dies halfway, you lose the event.

## Conclusion

Apply it when the projection is a current state and every event carries it whole: the tuple guard plus a single transaction gives you idempotency and determinism cheaply. Use the aggregate version as the ordering key whenever you have one, and keep the tuple with `event_id` for when there's no other option. If the projection is an accumulation of commuting deltas, the ordering guard doesn't help and `processed_events` is your only defence.

## References

- [PostgreSQL: `INSERT ... ON CONFLICT`](https://www.postgresql.org/docs/current/sql-insert.html)
- [PostgreSQL: row-wise comparison](https://www.postgresql.org/docs/current/functions-comparisons.html#ROW-WISE-COMPARISON)
