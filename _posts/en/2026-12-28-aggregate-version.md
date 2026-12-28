---
title: "The aggregate version: idempotency on the write side"
date: 2026-12-28 10:00:00 +0100
topic: "Versioning"
summary: "Optimistic concurrency, retryable commands and projectors that detect gaps."
ref: projectors-versions
tags: [event-sourcing, versioning, idempotency, interactive]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** one version number per aggregate does three jobs: it detects write conflicts, it makes retrying a command safe, and it tells the projector exactly what it's missing. Three cards, three labs.

## A number that grows one by one

In the [previous post](../2026-12-projectors-hands-on/) we ended by saying that, if you can, you should order by the **aggregate version** rather than the clock. Here's why it's worth so much.

Every order at the pizzeria is a **stream** of events: `v1 Created`, `v2 Item added`, `v3 Paid`... Each new event gets the next version, with no jumps. That tiny number solves problems on the write side (the *event store*) and on the read side (the projectors).

<div class="stepper" markdown="1">

<section class="step" data-title="Concurrency" markdown="1">

## Two clients, one version

Two employees open the same order while it's at v2 and decide incompatible things: one wants to **pay** it and the other to **cancel** it. Neither knows the other is working on it.

<div class="lab" data-lab="append"></div>

Things to try:

1. With the check **off**, send A and then B. Both events get in: the order ends up **paid and cancelled at once**.
2. Press **↺ Reset**, turn on `expected_version` and repeat. The second one gets a **conflict**: it expected v2, but the stream is already at v3.
3. Press “↻ B rereads” and send B again. Now it sees the order is already paid and can decide with the full picture.

That's **optimistic concurrency**: you lock nothing, and whoever writes second finds out. The loser is **never written** to the stream: the database rejects it. The client gets the conflict, rereads the state and decides again, so nothing is lost or duplicated.

In PostgreSQL a primary key does it for free:

```sql
CREATE TABLE events (
    stream_id   UUID    NOT NULL,
    version     INTEGER NOT NULL,
    type        TEXT    NOT NULL,
    data        JSONB   NOT NULL,
    command_id  UUID    NOT NULL,
    PRIMARY KEY (stream_id, version)
);

-- The client says: "I've read up to v2"
INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5);
-- If someone already wrote v3: unique_violation (23505) → conflict
```

Nobody has to remember to run any check: the database won't let two events occupy the same version.

</section>

<section class="step" data-title="Retries" markdown="1">

## The client that retries

Networks fail. The client sends “Pay”, the server applies it, but the **response is lost**. The client knows nothing: it only sees a timeout. What does it do? It retries, which is the sensible thing.

<div class="lab" data-lab="retry"></div>

Try the combinations of defences (remember to reset between each): send “Pay” and then retry.

- **No defence:** the retry is appended as a second event. **Charged twice.**
- **Only `expected_version`:** the retry crashes into v3. It isn't charged twice, but the client gets a conflict and **can't tell** whether that conflict is its own success or someone else's work.
- **With the `command_id` on the event:** the server recognises the command and answers “already applied, v3”. The client now knows it went through.

In the cases that work well, **a second event is never appended**. With `command_id`, the retry writes nothing: the server just returns the version of the event that already existed.

The version alone doesn't make commands idempotent: it detects conflicts, but it can't tell a retry from a competitor. That's why you need a command identifier, stored **inside the event** with a uniqueness constraint:

```sql
ALTER TABLE events
  ADD CONSTRAINT events_command_uniq UNIQUE (stream_id, command_id);

INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5)
ON CONFLICT (stream_id, command_id) DO NOTHING
RETURNING version;
-- No row? This command had already been applied:
--   SELECT version FROM events WHERE stream_id = $1 AND command_id = $5;
--   and answer success with that version.
```

One detail I checked on PostgreSQL 16: with `ON CONFLICT (stream_id, command_id) DO NOTHING`, a retry of the same command doesn't fail, but a **different** command trying the same version does raise `unique_violation`. Exactly what you want: repeated success is silent, a real conflict isn't.

</section>

<section class="step" data-title="Gaps" markdown="1">

## The projector that knows what it's missing

So far the version has ordered the writes. But it's also a gift for projectors: because the numbers are **consecutive**, a projector can tell exactly whether the next event is the one it expects.

Here, five events of the same aggregate add up to €100. Three projectors receive them:

<div class="lab" data-lab="gap"></div>

Things to try, one at a time:

1. **Shuffle** the arrival. “Drop if v ≤ last” loses amounts: an old event arrives late and gets thrown away. “Add everything” and the **strict** one get it right.
2. Turn on the **duplicate of v2**. “Add everything” inflates to €120.
3. Turn on **“Lose v3 on the way”**. The first two projectors give a wrong total and **nobody notices**. The strict one shows “⏳ v3 is missing: it knows and waits”.

### Read the trace

Under each projector is the **trace**: what it did with every event that reached it. This is what each line means:

- ✅ **applied**: the event was added.
- ✅ **duplicate ignored**: that version had already been applied (or was already parked). It does nothing, and that's correct.
- ⏳ **parked, waiting for vN**: it arrived too early, because its version is greater than last + 1. It's kept until the missing one arrives.
- ✅ **applied from the parking area**: the parked event could finally go in, because the event it was missing has arrived.
- ❌ **discarded: arrived late, amount lost**: an old event that arrives after a newer one. “Drop if v ≤ last” throws it away, and its amounts with it.
- **discarded: it was a duplicate (harmless)**: that same projector also throws duplicates away. The problem is that it **can't tell them apart** from an old event: both have a version ≤ the last one.
- ❌ **added twice**: “Add everything” doesn't look at versions, and the duplicate inflates the total.

An example: v1, v2, v4, v3 and v5 arrive. “Drop” applies v1, v2 and v4, and when v3 arrives (which is ≤ 4) it throws it away: **it loses €5**. The strict one applies v1 and v2, **parks v4** because v3 is missing, applies v3 when it arrives and **then** takes v4 out of the parking area. The final result is the same as if they had arrived in order.

The strict rule is very simple: I only apply an event if its version is **last + 1**. If it's lower or equal, it's a duplicate; if it's higher, there's a gap and I park it.

```sql
UPDATE order_projections
SET status       = $3,
    total_cents  = total_cents + $4,
    last_version = $2
WHERE order_id = $1
  AND last_version = $2 - 1;
-- 1 row  → applied.
-- 0 rows → duplicate ($2 <= last_version) or gap ($2 > last_version + 1):
--          look at last_version to tell them apart, then park or requeue the event.
```

And this does something you didn't expect: within **one aggregate**, the version replaces `processed_events`. The same comparison detects duplicates, enforces order and stops a counter from inflating, with no extra table of seen ids.

Two warnings:

- **It only holds within a single stream.** The version orders the events of one aggregate, not those of the whole system.
- **A permanent gap is an alarm**, not something to ignore: an event that never arrives means something got lost on the way.

</section>

</div>

## Putting it together

On write: `PRIMARY KEY (stream_id, version)` detects conflicts and `UNIQUE (stream_id, command_id)` makes retries idempotent. On read: `last_version = $2 - 1` orders, deduplicates and detects gaps. One number, three jobs.

And what's left for another post: what happens when the events' **schema** changes (v1 of an event doesn't have the same fields as v2) and the projector has to replay events from both worlds.
