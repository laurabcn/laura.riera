---
date: 2026-12-23 00:00:00 +0100
title: "Projectors idempotents: què fer amb dos events a la mateixa data"
topic: "Event sourcing"
summary: "Projectors idempotents a PostgreSQL: SQL complet, comptadors i matisos."
ref: projectors-ref
tags: [event-sourcing, sql, postgresql]
---

> **TL;DR:** un projector és idempotent si reaplicar un event no canvia res, i determinista si l'estat final no depèn de l'ordre d'arribada. Es pot aconseguir en una sola transacció de PostgreSQL amb una guarda de tuples `(occurred_at, sequence_num, event_id)`. Però el desempat per `event_id` només garanteix convergència, no que guanyi l'event correcte.

## Context

Un broker amb entrega *at-least-once* pot duplicar missatges i, entre particions, també els pot desordenar. El projector que construeix una projecció d'estat actual (aquí, `order_projections`) ha de tolerar-ho: el mateix event dues vegades, un event antic que arriba tard, o dos events amb la mateixa `occurred_at`.

## El problema

La guarda ingènua per saber si un event és més nou que el que ja tenim és comparar dates:

```sql
WHERE order_projections.last_occurred_at < EXCLUDED.last_occurred_at
```

Amb dos events a la mateixa data, la comparació estricta rebutja el segon, sigui quin sigui. Guanya el primer que arriba, i l'ordre d'arribada no és estable. Si reconstrueixes la projecció des de zero (replay), pots acabar amb un estat diferent del d'abans. Una projecció ha de ser reproduïble: el mateix log d'events ha de donar sempre el mateix estat.

## La solució

Tres peces: deduplicar per `event_id`, comparar una clau d'ordre completa en lloc d'una sola data, i fer-ho tot en una transacció.

### Esquema

```sql
CREATE TABLE order_projections (
    order_id          UUID PRIMARY KEY,
    status            TEXT NOT NULL,
    total_cents       INTEGER NOT NULL,
    last_occurred_at  TIMESTAMPTZ NOT NULL,
    last_sequence     BIGINT NOT NULL,
    last_event_id     UUID NOT NULL
);

-- Events ja vistos pel projector (deduplicació i auditoria)
CREATE TABLE processed_events (
    event_id      UUID PRIMARY KEY,
    order_id      UUID NOT NULL,
    occurred_at   TIMESTAMPTZ NOT NULL,
    sequence_num  BIGINT NOT NULL,
    applied       BOOLEAN NOT NULL, -- TRUE si ha modificat la projecció
    processed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`applied = FALSE` permet distingir als logs un duplicat exacte (ni tan sols arriba a inserir-se) d'un event diferent que va perdre: era més antic o va perdre el desempat.

### El projector

Per cada event arriben `$1 event_id`, `$2 order_id`, `$3 status`, `$4 total_cents`, `$5 occurred_at` i `$6 sequence_num`.

```sql
BEGIN;

-- 1) Deduplicació
INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $5, $6, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- Si no retorna cap fila, era un duplicat: l'aplicació fa ROLLBACK i para aquí.

-- 2) Projecció: només guanya l'event amb la clau d'ordre més gran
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
-- 3) Marquem si l'event s'ha aplicat de debò
UPDATE processed_events
SET applied = TRUE
WHERE event_id = $1
  AND EXISTS (SELECT 1 FROM upsert_proj);

COMMIT;
```

Dues coses a tenir en compte:

- **Els passos 1 i 2 han de ser sentències separades.** Si els ajuntes en un sol CTE, l'`UPDATE` final no veu la fila que acaba d'inserir el CTE (comparteixen snapshot) i `applied` no passa mai a `TRUE`. Comprovat amb PostgreSQL 16.
- **La comparació de tuples va d'esquerra a dreta.** Només mira el segon camp si el primer empata, i el tercer si empaten els dos primers.

### Què passa en cada cas

1. **Mateix event reintentat.** El pas 1 no retorna cap fila i l'aplicació para. És idempotent.
2. **Mateixa `occurred_at`, diferent `sequence_num`.** Guanya el `sequence_num` més alt.
3. **Mateixa `occurred_at` i mateix `sequence_num`.** Desempata `event_id`. Provat amb els dos ordres d'arribada: guanya sempre el mateix.
4. **Un event antic que arriba tard.** Es insereix a `processed_events` amb `applied = FALSE` i la projecció no canvia.

## Quina clau d'ordre triar

Aquí és on més fàcil és equivocar-se.

- **Si els events són del mateix agregat, ordena per la versió de l'agregat** (un número que creix un a un dins del seu *stream*) i deixa `occurred_at` fora. El rellotge de cada productor no és fiable i el *skew* entre màquines et pot posar events en l'ordre equivocat.
- **`sequence_num` ha de ser comparable.** No serveix l'offset del broker com a ordre global: només té sentit dins d'una partició. Si dos events de la mateixa comanda passen per particions diferents, els seus offsets no es poden comparar.
- **Només cal la tupla completa quan no hi ha ordre per agregat**, per exemple perquè hi ha diverses fonts sense ordre comú.
- **El desempat per `event_id` és determinista, no correcte.** Amb UUID v4 tria un guanyador arbitrari. Tots els nodes arriben al mateix estat, però aquest estat pot no ser el que el negoci esperava. Si dos events realment empaten, pregunta't si hi ha un ordre de domini que t'has deixat.

## Trade-offs

- **Pros:** convergeix tant si els events arriben desordenats com duplicats, i un replay reconstrueix exactament el mateix estat.
- **Contres:** la guarda descarta els events antics. Només és segur si **cada event porta l'estat complet** (aquí `status` i `total_cents` sempre van junts). Si un event és parcial, descartar-ne un d'antic pot fer perdre la part que només ell portava.
- **`processed_events` és redundant per a aquesta projecció.** Com que el `<` és estricte, reaplicar el mateix event no canvia res, ni que no hi hagués dedup. La taula és útil per a l'auditoria i imprescindible per als comptadors. Per cert, creix sense límit: planifica'n la retenció o el particionat.
- **Comptadors i agregacions.** Si el projector fa `total = total + delta`, la guarda `<` no serveix: un event antic encara s'ha de sumar. Aquí la clau és que la inserció a `processed_events` i la suma passin a la mateixa sentència:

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

Un reintent no retorna cap fila a `new_event`, de manera que no suma res (comprovat: 50, 50 duplicat i 25 donen 75). Això només val si els deltes commuten; si l'ordre importa, necessites una guarda d'ordre igualment.

- **Concurrència.** `ON CONFLICT (order_id) DO UPDATE` serialitza les escriptures sobre la mateixa fila i reavalua el `WHERE` contra l'última versió, així que la guarda és segura. Però pots rebre un deadlock o un error de serialització: reintenta la transacció en els codis `40P01` i `40001`.
- **Confirma l'offset després del `COMMIT`.** Tot això existeix perquè el broker pot reenviar. Si confirmes l'offset abans, i el projector cau a mig camí, perds l'event.

## Conclusió

Aplica-ho quan la projecció és un estat actual i cada event el porta sencer: la guarda de tuples més la transacció única et dona idempotència i determinisme per poc. Fes servir la versió de l'agregat com a clau d'ordre sempre que la tinguis, i deixa la tupla amb `event_id` per quan no hi ha cap altra opció. Si la projecció és un acumulat de deltes que commuten, la guarda d'ordre no serveix i `processed_events` és la teva única defensa.

## Referències

- [PostgreSQL: `INSERT ... ON CONFLICT`](https://www.postgresql.org/docs/current/sql-insert.html)
- [PostgreSQL: comparació de files (*row-wise comparison*)](https://www.postgresql.org/docs/current/functions-comparisons.html#ROW-WISE-COMPARISON)
