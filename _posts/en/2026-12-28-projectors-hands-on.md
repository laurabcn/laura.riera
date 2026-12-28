---
title: "Idempotent projectors, hands-on"
date: 2026-12-28 09:00:00 +0100
topic: "Idempotency"
summary: "Three interactive labs: ordering, duplicates and tie-breaking."
ref: projectors-play
tags: [event-sourcing, projectors, interactive]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** three cards to understand how a projector copes with events that arrive out of order, duplicated and tied. Each card has a lab you can break yourself.

## The pizzeria where everything arrives out of order

Picture a pizzeria. Every order goes through three moments, and each moment is an **event**: **created** (someone ordered the pizza), **paid** (the card went through) and **shipped** (the courier left).

A screen in the kitchen shows the current state of each order. That screen is a **projection**, and the program that keeps it up to date is the **projector**: it reads the events and keeps the most recent one.

Easy, right? The catch is that events don't arrive through a tidy pipe, but through a **broker** that can reorder them, duplicate them, or deliver them with the same timestamp. Let's take it step by step: use **Next** to move on.

<div class="stepper" markdown="1">

<section class="step" data-title="Order" markdown="1">

## Order: two events, the same timestamp

**“Paid” and “Shipped” happen in the same second** (the payment is approved and the shipping system reacts instantly). You have three projectors that decide who wins in different ways. The correct final state is **shipped**, and the initial order is the natural one, the easiest of all.

<div class="lab" data-lab="reorder"></div>

Things to try:

- **Look at the original order.** The events arrive in perfect order and “Compare date only” still fails. Why? Paid and Shipped have the same date, the comparison is strict (`<`), and the second one never takes over.
- **Try to find an order where “Last to arrive wins” gets it right.** You can, but only in two orders out of six: luck, not design.
- **Press “Try all 6 orders”.** Only the tuple always ends at “shipped”.

It isn't just a display glitch: if you rebuild the projection from scratch (a *replay*) and the order changes, the final state can differ. A projection must be **reproducible**.

**The idea that fixes it:** when the date ties, look at the next field. Compare a three-field key, where each field is only looked at if the previous one tied:

```sql
WHERE (order_projections.last_occurred_at,
       order_projections.last_sequence,
       order_projections.last_event_id)
    < (EXCLUDED.last_occurred_at,
       EXCLUDED.last_sequence,
       EXCLUDED.last_event_id)
```

</section>

<section class="step" data-title="Duplicates" markdown="1">

## Duplicates: the waiter who charges twice

A waiter writes down every payment they are told about on the table's bill. If someone repeats “they paid €50” twice and the waiter doesn't notice it's the same payment, they'll write down €100. Brokers do exactly that: so they never lose a message, they prefer to send too many. It's called *at-least-once* delivery.

A projector is **idempotent** when reapplying the same event changes nothing. Here are two projections fed by the same events: a **counter** and a **state projection**.

<div class="lab" data-lab="dedupe"></div>

Things to try:

1. With the defence **off**, deliver one payment and resend it a few times. The counter keeps climbing; the state doesn't change.
2. Switch the defence on and repeat. The duplicate is ignored and the total is correct.
3. Press **🌪️ Chaos**: each payment arrives 1 to 3 times, in shuffled order. With the defence on, the result is always €85.

The **state projection** needs no extra defence: because the guard is a strict `<`, applying the same event again never wins. The **counter** does need one, because adding isn't idempotent. The defence is to remember the `event_id`s already seen, **inside the same transaction** as the update:

```sql
BEGIN;

INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $3, $4, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- No row returned? It was a duplicate: ROLLBACK and bail out.

-- ... your update goes here ...

COMMIT;
```

Acknowledge the offset to the broker **after** the `COMMIT`, and remember that `processed_events` grows without bound: decide how long ids need to be remembered.

</section>

<section class="step" data-title="Tie-break" markdown="1">

## Tie-breaking: tuples, clocks and UUIDs

PostgreSQL compares a tuple the way you'd sort words in a dictionary: you look at the first field; only if they tie do you move on to the second. Edit two events, A and B, and notice that **both arrival orders** are always checked: a good tie-breaker gives the same winner in both.

<div class="lab" data-lab="tuple"></div>

Three presets, to try in this order:

1. **Same date.** The sequence decides. All correct.
2. **Full tie.** Same date and same sequence; the `id` decides. Look at the warning: every node picks the same winner, but the criterion is **arbitrary**. Press 🎲 to change the ids and watch the winner flip for no business reason at all.
3. **Skewed clock.** Event A has the higher date but the lower version: the machine that produced it had its clock ahead. With the `(date, seq, id)` key, A wins, which is the wrong one. Switch the key to **“(seq, id) — aggregate version”** and B wins, the correct one.

What we take away:

- **Deterministic isn't correct.** A UUID tie-breaker stops nodes from diverging, but it doesn't tell you which of the two events is “the right one”.
- **The clock is the worst referee.** If the events belong to the same aggregate, number them (the aggregate **version**: 1, 2, 3...) and order by that.
- **`seq` has to be comparable.** A broker offset only has an order within a partition.
- **The guard is only safe with full-state events.** If an event is partial, discarding an old one can lose a field that only it carried.

</section>

</div>

## Putting it together

Order, duplicates and tie-breaking, combined in a single PostgreSQL transaction, are the [reference version](../2026-12-idempotent-projectors/), with the full SQL, counters and the concurrency caveats.

One engineering warning: in a single CTE the final `UPDATE` doesn't see the row the CTE has just inserted. Keep the `processed_events` insert and the projection as **two statements** inside the transaction.
