---
title: "Proyectores idempotentes, jugando"
date: 2026-12-28 09:00:00 +0100
topic: "Idempotencia"
summary: "Tres laboratorios interactivos: orden, duplicados y desempate."
ref: projectors-play
tags: [event-sourcing, proyectores, interactivo]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** tres tarjetas para entender cómo un proyector aguanta eventos desordenados, duplicados y empatados. En cada tarjeta hay un laboratorio que puedes romper tú mismo.

## La pizzería donde todo llega desordenado

Imagina una pizzería. Cada pedido pasa por tres momentos, y cada momento es un **evento**: **creado** (han pedido la pizza), **pagado** (la tarjeta ha pasado) y **enviado** (el repartidor ha salido).

Una pantalla en la cocina muestra el estado actual de cada pedido. Esa pantalla es una **proyección**, y el programa que la mantiene es el **proyector**: lee los eventos y se queda con el más reciente.

Fácil, ¿no? El problema es que los eventos no llegan por un tubo ordenado, sino por un **broker** que puede desordenarlos, duplicarlos o hacerlos llegar con la misma fecha. Vamos por partes: usa **Siguiente** para avanzar.

<div class="stepper" markdown="1">

<section class="step" data-title="Orden" markdown="1">

## El orden: dos eventos, la misma fecha

**«Pagado» y «Enviado» ocurren en el mismo segundo** (el pago se aprueba y el sistema de envíos reacciona al instante). Tienes tres proyectores que deciden de maneras distintas quién gana. El estado final correcto es **enviado**, y el orden inicial es el natural, el más fácil de todos.

<div class="lab" data-lab="reorder"></div>

Cosas que probar:

- **Mira el orden original.** Los eventos llegan en el orden perfecto y, aun así, «Compara solo la fecha» falla. ¿Por qué? Pagado y Enviado tienen la misma fecha, la comparación es estricta (`<`), y el segundo nunca se impone.
- **Intenta encontrar un orden donde «El último en llegar gana» acierte.** Puedes, pero solo en dos órdenes de seis: es suerte, no diseño.
- **Pulsa «Prueba los 6 órdenes».** Solo la tupla termina siempre en «enviado».

No es solo un fallo de pantalla: si reconstruyes la proyección desde cero (un *replay*) y el orden cambia, el estado final puede ser distinto. Una proyección tiene que ser **reproducible**.

**La idea que lo arregla:** cuando la fecha empata, mira el campo siguiente. Compara una clave de tres campos, y cada campo solo se mira si el anterior ha empatado:

```sql
WHERE (order_projections.last_occurred_at,
       order_projections.last_sequence,
       order_projections.last_event_id)
    < (EXCLUDED.last_occurred_at,
       EXCLUDED.last_sequence,
       EXCLUDED.last_event_id)
```

</section>

<section class="step" data-title="Duplicados" markdown="1">

## Los duplicados: el camarero que cobra dos veces

Un camarero apunta en la cuenta de la mesa cada pago que le dicen. Si alguien le repite dos veces «han pagado 50 €» y él no se da cuenta de que es el mismo pago, apuntará 100 €. Los brokers hacen exactamente eso: para no perder nunca un mensaje, prefieren enviar de más. Se llama *at-least-once*, «al menos una vez».

Un proyector es **idempotente** cuando reaplicar el mismo evento no cambia nada. Aquí hay dos proyecciones alimentadas por los mismos eventos: un **contador** y una **proyección de estado**.

<div class="lab" data-lab="dedupe"></div>

Cosas que probar:

1. Con la defensa **desactivada**, entrega un pago y reenvíalo unas cuantas veces. El contador sube y sube; el estado no cambia.
2. Activa la defensa y repítelo. El duplicado se ignora y el total es correcto.
3. Pulsa **🌪️ Caos**: cada pago llega entre 1 y 3 veces y en orden mezclado. Con la defensa activada, el resultado siempre es 85 €.

La **proyección de estado** no necesita defensa extra: como la guarda es un `<` estricto, volver a aplicar el mismo evento nunca gana. El **contador** sí la necesita, porque sumar no es idempotente. La defensa es recordar los `event_id` ya vistos, **dentro de la misma transacción** que la actualización:

```sql
BEGIN;

INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $3, $4, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- ¿Ninguna fila devuelta? Era un duplicado: ROLLBACK y fuera.

-- ... aquí tu actualización ...

COMMIT;
```

Confirma el offset al broker **después** del `COMMIT`, y recuerda que `processed_events` crece sin límite: decide cuánto tiempo hay que recordar los ids.

</section>

<section class="step" data-title="Desempate" markdown="1">

## El desempate: tuplas, relojes y UUID

PostgreSQL compara una tupla como ordenarías palabras en el diccionario: miras el primer campo; solo si empatan pasas al segundo. Edita dos eventos, A y B, y fíjate en que siempre se comprueban **los dos órdenes de llegada**: un buen desempate da el mismo ganador en ambos.

<div class="lab" data-lab="tuple"></div>

Tres escenarios predefinidos, para probar en este orden:

1. **Misma fecha.** Decide la secuencia. Todo correcto.
2. **Empate total.** Fecha y secuencia iguales; decide el `id`. Fíjate en el aviso: todos los nodos eligen el mismo ganador, pero el criterio es **arbitrario**. Pulsa 🎲 para cambiar los ids y verás cómo el ganador cambia sin ninguna razón de negocio.
3. **Reloj desajustado.** El evento A tiene la fecha más alta, pero la versión más baja: la máquina que lo produjo tenía el reloj adelantado. Con la clave `(fecha, seq, id)` gana A, que es el equivocado. Cambia la clave a **«(seq, id) — versión del agregado»** y gana B, el correcto.

Qué sacamos de esto:

- **Determinista no es correcto.** Un desempate por UUID evita que los nodos diverjan, pero no te dice cuál de los dos eventos es «el bueno».
- **El reloj es el peor árbitro.** Si los eventos son del mismo agregado, numéralos (la **versión** del agregado: 1, 2, 3...) y ordena por eso.
- **La `seq` tiene que ser comparable.** El offset de un broker solo tiene orden dentro de una partición.
- **La guarda solo es segura con eventos de estado completo.** Si un evento es parcial, descartar uno antiguo puede hacer perder un campo que solo él llevaba.

</section>

</div>

## Todo junto

Orden, duplicados y desempate, juntos en una sola transacción de PostgreSQL, son la [versión de referencia](../2026-12-proyectores-idempotentes/), con el SQL completo, los contadores y los matices de concurrencia.

Una advertencia de ingeniería: en un solo CTE el `UPDATE` final no ve la fila que acaba de insertar el CTE. Mantén la inserción de `processed_events` y la proyección como **dos sentencias** dentro de la transacción.
