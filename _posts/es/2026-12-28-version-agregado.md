---
title: "La versión del agregado: idempotencia al escribir"
date: 2026-12-28 10:00:00 +0100
topic: "Versionado"
summary: "Concurrencia optimista, comandos que se pueden reintentar y proyectores que detectan huecos."
ref: projectors-versions
tags: [event-sourcing, versionado, idempotencia, interactivo]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** un número de versión por agregado sirve para tres cosas: detectar conflictos de escritura, hacer que reintentar un comando sea seguro, y que el proyector sepa exactamente qué le falta. Tres tarjetas, tres laboratorios.

## Un número que crece de uno en uno

En el [post anterior](../2026-12-proyectores-jugando/) acabábamos diciendo que, si puedes, ordenes por la **versión del agregado** y no por el reloj. Aquí vemos por qué vale tanto.

Cada pedido de la pizzería es un **stream** de eventos: `v1 Creado`, `v2 Línea añadida`, `v3 Pagado`... Cada evento nuevo recibe la versión siguiente, sin saltos. Ese número, tan pequeño, resuelve problemas tanto al escribir (el *event store*) como al leer (los proyectores).

<div class="stepper" markdown="1">

<section class="step" data-title="Concurrencia" markdown="1">

## Dos clientes, una misma versión

Dos empleados abren el mismo pedido cuando está en la v2 y deciden cosas incompatibles: uno lo quiere **pagar** y el otro **cancelar**. Ninguno de los dos sabe que el otro está trabajando en él.

<div class="lab" data-lab="append"></div>

Cosas que probar:

1. Con la comprobación **desactivada**, envía A y luego B. Los dos eventos entran: el pedido queda **pagado y cancelado a la vez**.
2. Pulsa **↺ Reinicia**, activa `expected_version` y repítelo. El segundo recibe un **conflicto**: esperaba v2, pero el stream ya está en v3.
3. Pulsa «↻ B relee» y vuelve a enviar B. Ahora ve que el pedido ya está pagado y puede decidir con conocimiento de causa.

Esto es la **concurrencia optimista**: no bloqueas nada, y quien escribe después lo detecta. En PostgreSQL lo hace gratis una clave primaria:

```sql
CREATE TABLE events (
    stream_id   UUID    NOT NULL,
    version     INTEGER NOT NULL,
    type        TEXT    NOT NULL,
    data        JSONB   NOT NULL,
    command_id  UUID    NOT NULL,
    PRIMARY KEY (stream_id, version)
);

-- El cliente dice: «yo he leído hasta la v2»
INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5);
-- Si alguien ya ha escrito la v3: unique_violation (23505) → conflicto
```

Nadie tiene que acordarse de hacer ninguna comprobación: la base de datos no deja que dos eventos ocupen la misma versión.

</section>

<section class="step" data-title="Reintentos" markdown="1">

## El cliente que reintenta

Las redes fallan. El cliente envía «Paga», el servidor lo aplica, pero la **respuesta se pierde**. El cliente no sabe nada: solo ve un timeout. ¿Qué hace? Reintenta, que es lo sensato.

<div class="lab" data-lab="retry"></div>

Prueba las combinaciones de defensas (recuerda reiniciar entre cada una): envía «Paga» y luego reintenta.

- **Ninguna defensa:** el reintento se añade como un segundo evento. **Cobrado dos veces.**
- **Solo `expected_version`:** el reintento se estrella contra la v3. No se cobra dos veces, pero el cliente recibe un conflicto y **no puede saber** si ese conflicto es su propio éxito o la obra de otro.
- **Con el `command_id` en el evento:** el servidor reconoce el comando y responde «ya aplicado, v3». El cliente ya sabe que fue bien.

La versión sola no hace idempotentes los comandos: detecta conflictos, pero no distingue un reintento de un competidor. Por eso hace falta un identificador de comando, guardado **dentro del evento** y con una restricción de unicidad:

```sql
ALTER TABLE events
  ADD CONSTRAINT events_command_uniq UNIQUE (stream_id, command_id);

INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5)
ON CONFLICT (stream_id, command_id) DO NOTHING
RETURNING version;
-- ¿Ninguna fila? Este comando ya se había aplicado:
--   SELECT version FROM events WHERE stream_id = $1 AND command_id = $5;
--   y responde éxito con esa versión.
```

Un detalle que he comprobado con PostgreSQL 16: con `ON CONFLICT (stream_id, command_id) DO NOTHING`, el reintento del mismo comando no falla, pero un comando **distinto** que intenta la misma versión sí lanza `unique_violation`. Exactamente lo que quieres: el éxito repetido es silencioso, el conflicto real no.

</section>

<section class="step" data-title="Huecos" markdown="1">

## El proyector que sabe qué le falta

Hasta ahora la versión ha ordenado las escrituras. Pero también es un regalo para los proyectores: como los números son **consecutivos**, un proyector puede saber exactamente si el siguiente evento es el que toca.

Aquí cinco eventos de un mismo agregado suman 100 €. Tres proyectores los reciben:

<div class="lab" data-lab="gap"></div>

Cosas que probar, una por una:

1. **Mezcla** la llegada. «Descarta si v ≤ última» pierde importes: un evento antiguo llega tarde y se tira. «Súmalo todo» y el **estricto** aciertan.
2. Activa el **duplicado de v2**. «Súmalo todo» se infla hasta 120 €.
3. Activa **«Se pierde v3 por el camino»**. Los dos primeros proyectores dan un total equivocado y **nadie se da cuenta**. El estricto muestra «⏳ falta v3: lo sabe y espera».

La regla estricta es muy simple: solo aplico el evento si su versión es **la última + 1**. Si es menor o igual, es un duplicado; si es mayor, hay un hueco y lo aparco.

```sql
UPDATE order_projections
SET status       = $3,
    total_cents  = total_cents + $4,
    last_version = $2
WHERE order_id = $1
  AND last_version = $2 - 1;
-- 1 fila  → aplicado.
-- 0 filas → duplicado ($2 <= last_version) o hueco ($2 > last_version + 1):
--           mira last_version para distinguirlo y aparca o reencola el evento.
```

Y esto hace algo que no esperabas: en **un agregado**, la versión hace de `processed_events`. La misma comparación detecta duplicados, impone el orden y evita que un contador se infle, sin ninguna tabla extra de ids vistos.

Dos advertencias:

- **Solo vale dentro de un mismo stream.** La versión ordena los eventos de un agregado, no los de todo el sistema.
- **Un hueco para siempre es una alerta**, no algo que ignorar: un evento que no llega nunca significa que algo se ha perdido por el camino.

</section>

</div>

## Todo junto

Escribiendo: `PRIMARY KEY (stream_id, version)` detecta conflictos y `UNIQUE (stream_id, command_id)` hace idempotentes los reintentos. Leyendo: `last_version = $2 - 1` ordena, deduplica y detecta huecos. Un mismo número, tres trabajos.

Y lo que queda para otro post: qué pasa cuando cambia **el esquema** de los eventos (la v1 de un evento no tiene los mismos campos que la v2) y el proyector tiene que hacer un replay con eventos de los dos mundos.
