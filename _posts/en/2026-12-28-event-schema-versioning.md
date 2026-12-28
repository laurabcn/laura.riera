---
title: "When the event schema changes: upcasting"
date: 2026-12-28 11:00:00 +0100
topic: "Schema"
summary: "Chained upcasters, why they must be pure and which strategy to pick for each change."
ref: projectors-schema
tags: [event-sourcing, versioning, schema, interactive]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** events aren't edited, but their schema changes. An *upcaster* translates old events into the current shape as they're read, and it's only safe if it's a pure function. Three cards to see it.

## Two numbers you shouldn't mix up

In the earlier posts we talked about the [aggregate version](../2026-12-aggregate-version/): an event's position inside its stream (`v1`, `v2`, `v3`...). This post is about something else: the **schema version**, that is, the *shape* of the event's data. In the database I'd keep them apart with different names:

```sql
ALTER TABLE events
  ADD COLUMN schema_version SMALLINT    NOT NULL DEFAULT 1,
  ADD COLUMN recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now();
-- version        → where the event sits inside the stream
-- schema_version → what shape its data has
```

The problem: an event stored a year ago **can't be touched**, but today's code expects new data. In a *replay*, events from every era show up mixed together.

<div class="stepper" markdown="1">

<section class="step" data-title="Upcasting" markdown="1">

## One event, three shapes

`OrderPlaced` has changed twice: in **v2** the customer name was split into `first_name` and `last_name`, and in **v3** the amount went from euros (with decimals) to **whole cents**. Today's projector only understands v3.

<div class="lab" data-lab="schema"></div>

Things to try:

1. **With no upcaster**, only the v4 event is read (it was born in v3). Revenue is €15, and the rest of the events are ignored with an error.
2. Turn on **only “v2 → v3”**. The v2 events are read, but the v1 ones aren't: they're still on schema v1.
3. Try **only “v1 → v2”**. Now no v1 event is read: they end up at v2, and the projector wants v3.
4. Turn on **both**. The upcasters **chain**: a v1 event goes through v1→v2 and then v2→v3. Correct total: €61.25.

An upcaster is simply a function that takes one schema step while reading:

```php
function upcast(array $event): array
{
    if ($event['schema_version'] === 1) {
        [$first, $last] = array_pad(explode(' ', $event['data']['customer'], 2), 2, '');
        $event['data'] = ['first_name' => $first, 'last_name' => $last, 'total' => $event['data']['total']];
        $event['schema_version'] = 2;
    }
    if ($event['schema_version'] === 2) {
        $event['data'] = [
            'first_name'  => $event['data']['first_name'],
            'last_name'   => $event['data']['last_name'],
            'total_cents' => (int) round($event['data']['total'] * 100),
        ];
        $event['schema_version'] = 3;
    }
    return $event;
}
```

Each `if` knows how to make a single jump, and the chain does the rest. When a v4 arrives, you add one block and leave the others alone.

**Careful:** splitting a name on the first space is an **assumption**. “Maria del Carmen García” would end up with `last_name = "del Carmen García"`. An upcaster that splits data is guessing, and that decision is written into the code forever.

</section>

<section class="step" data-title="Purity" markdown="1">

## The upcaster must be pure

The old events had no `placed_at`, and the new schema wants it. The upcaster has to fill it in with something. Choose what, run two replays and compare them.

<div class="lab" data-lab="pure"></div>

Things to try:

- With **`now()`**: every replay gives different times. Today's projection isn't yesterday's, even though they start from the same events.
- With **`recorded_at`**: every replay is identical, because the date comes from the stored event.
- With **`null`**: it's stable too, but you've lost information.

This ties back to the first post in the series: a projection must be **reproducible**. If the upcaster consults the clock, a random number or an external API, the *replay* stops being deterministic and you can no longer trust rebuilding a state.

```php
// ❌ every replay produces a different value
$event['data']['placed_at'] = (new DateTimeImmutable())->format('H:i:s');

// ✅ the same event always produces the same result
$event['data']['placed_at'] = $event['recorded_at'];
```

The rule is that the upcaster must be a function of **the stored event only** (its data and metadata). No clock, no randomness, no outside lookups. If you need an external value, like a currency exchange rate, it isn't an upcaster: it's a decision that had to be made **when the event was written**.

</section>

<section class="step" data-title="Strategy" markdown="1">

## Which change, which strategy

Not every change needs the same remedy. Pick a change and see which strategies fit:

<div class="lab" data-lab="strategy"></div>

The rules that come out of it:

1. **Never edit an event in place.** The history is the source of truth.
2. **Compatible changes** (adding an optional field): a tolerant reader is enough.
3. **Structural changes** (renaming, splitting, changing units): upcasting.
4. **Changes of meaning**: create a **new event type**. The past keeps its meaning, and the new code listens to the new type.

When the upcaster chain gets long, or reading it costs too much, you can **migrate the store**: copy the events into a new table already transformed, **without modifying the originals**. That way you can verify the result and roll back.

```sql
-- v1 → v3 in one go, into a copy (the originals stay intact)
INSERT INTO events_v3 (stream_id, version, type, schema_version, data, command_id, recorded_at)
SELECT stream_id, version, type, 3,
       jsonb_build_object(
         'first_name',  split_part(data->>'customer', ' ', 1),
         'last_name',   btrim(substr(data->>'customer',
                                     length(split_part(data->>'customer', ' ', 1)) + 1)),
         'total_cents', round((data->>'total')::numeric * 100)::int),
       command_id, recorded_at
FROM events
WHERE type = 'OrderPlaced' AND schema_version = 1;
```

Notice that `version` and `recorded_at` are copied **as they are**: the position in the stream and the original moment don't change, only the shape of the data.

</section>

</div>

## Putting it together

Three posts, three layers: [ordering and duplicates](../2026-12-projectors-hands-on/) in the projector, [aggregate version](../2026-12-aggregate-version/) on write, and the schema version here, on read. Each number solves a different problem. What matters is that you don't mix them up, in the code or in the column names.
