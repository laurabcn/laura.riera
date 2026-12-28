---
date: 2026-12-23 00:00:00 +0100
title: "Proyectores idempotentes: qué hacer con dos eventos en la misma fecha"
topic: "Event sourcing"
summary: "Proyectores idempotentes en PostgreSQL: SQL completo, contadores y matices."
ref: projectors-ref
tags: [event-sourcing, sql, postgresql]
---

> **TL;DR:** un proyector es idempotente si reaplicar un evento no cambia nada, y determinista si el estado final no depende del orden de llegada. Se puede conseguir en una sola transacción de PostgreSQL con una guarda de tuplas `(occurred_at, sequence_num, event_id)`. Pero el desempate por `event_id` solo garantiza convergencia, no que gane el evento correcto.

## Contexto

Un broker con entrega *at-least-once* puede duplicar mensajes y, entre particiones, también desordenarlos. El proyector que construye una proyección de estado actual (aquí, `order_projections`) debe tolerarlo: el mismo evento dos veces, un evento antiguo que llega tarde, o dos eventos con la misma `occurred_at`.

## El problema

La guarda ingenua para saber si un evento es más nuevo que el que ya tenemos es comparar fechas:

```sql
WHERE order_projections.last_occurred_at < EXCLUDED.last_occurred_at
```

Con dos eventos en la misma fecha, la comparación estricta rechaza el segundo, sea cual sea. Gana el primero que llega, y el orden de llegada no es estable. Si reconstruyes la proyección desde cero (replay), puedes acabar con un estado distinto al de antes. Una proyección debe ser reproducible: el mismo log de eventos tiene que dar siempre el mismo estado.

## La solución

Tres piezas: deduplicar por `event_id`, comparar una clave de orden completa en lugar de una sola fecha, y hacerlo todo en una transacción.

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

-- Eventos ya vistos por el proyector (deduplicación y auditoría)
CREATE TABLE processed_events (
    event_id      UUID PRIMARY KEY,
    order_id      UUID NOT NULL,
    occurred_at   TIMESTAMPTZ NOT NULL,
    sequence_num  BIGINT NOT NULL,
    applied       BOOLEAN NOT NULL, -- TRUE si ha modificado la proyección
    processed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`applied = FALSE` permite distinguir en los logs un duplicado exacto (ni siquiera llega a insertarse) de un evento distinto que perdió: era más antiguo o perdió el desempate.

### El proyector

Por cada evento llegan `$1 event_id`, `$2 order_id`, `$3 status`, `$4 total_cents`, `$5 occurred_at` y `$6 sequence_num`.

```sql
BEGIN;

-- 1) Deduplicación
INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $5, $6, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- Si no devuelve ninguna fila, era un duplicado: la aplicación hace ROLLBACK y para aquí.

-- 2) Proyección: solo gana el evento con la clave de orden más grande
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
-- 3) Marcamos si el evento se ha aplicado de verdad
UPDATE processed_events
SET applied = TRUE
WHERE event_id = $1
  AND EXISTS (SELECT 1 FROM upsert_proj);

COMMIT;
```

Dos cosas a tener en cuenta:

- **Los pasos 1 y 2 tienen que ser sentencias separadas.** Si los juntas en un solo CTE, el `UPDATE` final no ve la fila que acaba de insertar el CTE (comparten snapshot) y `applied` nunca pasa a `TRUE`. Comprobado con PostgreSQL 16.
- **La comparación de tuplas va de izquierda a derecha.** Solo mira el segundo campo si el primero empata, y el tercero si empatan los dos primeros.

### Qué pasa en cada caso

1. **Mismo evento reintentado.** El paso 1 no devuelve ninguna fila y la aplicación para. Es idempotente.
2. **Misma `occurred_at`, distinto `sequence_num`.** Gana el `sequence_num` más alto.
3. **Misma `occurred_at` y mismo `sequence_num`.** Desempata `event_id`. Probado con los dos órdenes de llegada: gana siempre el mismo.
4. **Un evento antiguo que llega tarde.** Se inserta en `processed_events` con `applied = FALSE` y la proyección no cambia.

## Qué clave de orden elegir

Aquí es donde es más fácil equivocarse.

- **Si los eventos son del mismo agregado, ordena por la versión del agregado** (un número que crece de uno en uno dentro de su *stream*) y deja `occurred_at` fuera. El reloj de cada productor no es fiable y el *skew* entre máquinas puede poner eventos en el orden equivocado.
- **`sequence_num` tiene que ser comparable.** No sirve el offset del broker como orden global: solo tiene sentido dentro de una partición. Si dos eventos del mismo pedido pasan por particiones distintas, sus offsets no se pueden comparar.
- **Solo hace falta la tupla completa cuando no hay orden por agregado**, por ejemplo porque hay varias fuentes sin orden común.
- **El desempate por `event_id` es determinista, no correcto.** Con UUID v4 elige un ganador arbitrario. Todos los nodos llegan al mismo estado, pero ese estado puede no ser el que el negocio esperaba. Si dos eventos realmente empatan, pregúntate si te has dejado un orden de dominio.

## Trade-offs

- **Pros:** converge tanto si los eventos llegan desordenados como duplicados, y un replay reconstruye exactamente el mismo estado.
- **Contras:** la guarda descarta los eventos antiguos. Solo es segura si **cada evento lleva el estado completo** (aquí `status` y `total_cents` siempre van juntos). Si un evento es parcial, descartar uno antiguo puede hacer perder la parte que solo él llevaba.
- **`processed_events` es redundante para esta proyección.** Como el `<` es estricto, reaplicar el mismo evento no cambia nada, aunque no hubiera dedup. La tabla es útil para la auditoría e imprescindible para los contadores. Por cierto, crece sin límite: planifica su retención o particionado.
- **Contadores y agregaciones.** Si el proyector hace `total = total + delta`, la guarda `<` no sirve: un evento antiguo todavía hay que sumarlo. Aquí la clave es que la inserción en `processed_events` y la suma ocurran en la misma sentencia:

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

Un reintento no devuelve ninguna fila en `new_event`, de modo que no suma nada (comprobado: 50, 50 duplicado y 25 dan 75). Esto solo vale si los deltas conmutan; si el orden importa, necesitas una guarda de orden igualmente.

- **Concurrencia.** `ON CONFLICT (order_id) DO UPDATE` serializa las escrituras sobre la misma fila y reevalúa el `WHERE` contra la última versión, así que la guarda es segura. Pero puedes recibir un deadlock o un error de serialización: reintenta la transacción con los códigos `40P01` y `40001`.
- **Confirma el offset después del `COMMIT`.** Todo esto existe porque el broker puede reenviar. Si confirmas el offset antes, y el proyector cae a medio camino, pierdes el evento.

## Conclusión

Aplícalo cuando la proyección es un estado actual y cada evento lo lleva entero: la guarda de tuplas más la transacción única te da idempotencia y determinismo por poco. Usa la versión del agregado como clave de orden siempre que la tengas, y deja la tupla con `event_id` para cuando no hay otra opción. Si la proyección es un acumulado de deltas que conmutan, la guarda de orden no sirve y `processed_events` es tu única defensa.

## Referencias

- [PostgreSQL: `INSERT ... ON CONFLICT`](https://www.postgresql.org/docs/current/sql-insert.html)
- [PostgreSQL: comparación de filas (*row-wise comparison*)](https://www.postgresql.org/docs/current/functions-comparisons.html#ROW-WISE-COMPARISON)
