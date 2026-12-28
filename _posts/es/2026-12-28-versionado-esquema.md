---
title: "Cuando cambia el esquema de los eventos: upcasting"
date: 2026-12-28 11:00:00 +0100
topic: "Esquema"
summary: "Upcasters encadenados, por qué deben ser puros y qué estrategia elegir para cada cambio."
ref: projectors-schema
tags: [event-sourcing, versionado, esquema, interactivo]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** los eventos no se editan, pero su esquema cambia. Un *upcaster* traduce los eventos viejos a la forma actual al leerlos, y solo es seguro si es una función pura. Tres tarjetas para verlo.

## Dos números que no hay que confundir

En los posts anteriores hemos hablado de la [versión del agregado](../2026-12-version-agregado/): la posición de un evento dentro de su stream (`v1`, `v2`, `v3`...). Este post va de otra cosa: la **versión del esquema**, es decir, la *forma* de los datos del evento. En la base de datos los separaría con nombres distintos:

```sql
ALTER TABLE events
  ADD COLUMN schema_version SMALLINT    NOT NULL DEFAULT 1,
  ADD COLUMN recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now();
-- version        → dónde está el evento dentro del stream
-- schema_version → qué forma tienen sus datos
```

El problema: un evento guardado hace un año **no se puede tocar**, pero el código de hoy espera datos nuevos. En el *replay* aparecen eventos de todas las épocas mezclados.

<div class="stepper" markdown="1">

<section class="step" data-title="Upcasting" markdown="1">

## Un evento, tres formas

`OrderPlaced` ha cambiado dos veces: en la **v2** el nombre del cliente se partió en `first_name` y `last_name`, y en la **v3** el importe pasó de euros (con decimales) a **céntimos enteros**. El proyector de hoy solo entiende la v3.

<div class="lab" data-lab="schema"></div>

Cosas que probar:

1. **Sin ningún upcaster**, solo se lee el evento v4 (que ya nació en la v3). Los ingresos son 15 €, y el resto de eventos se ignoran con un error.
2. Activa **solo «v2 → v3»**. Los eventos v2 se leen, pero los v1 no: todavía están en el esquema v1.
3. Prueba **solo «v1 → v2»**. Ahora ningún evento v1 se lee: quedan en la v2, y el proyector quiere la v3.
4. Activa **los dos**. Los upcasters se **encadenan**: un evento v1 pasa por v1→v2 y luego por v2→v3. Total correcto: 61,25 €.

Un upcaster es, simplemente, una función que da un paso de esquema al leer:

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

Cada `if` sabe dar un solo salto, y la cadena hace el resto. Cuando haya una v4, añades un bloque y no tocas los demás.

**Ojo:** partir un nombre por el primer espacio es una **suposición**. «María del Carmen García» quedaría con `last_name = "del Carmen García"`. Un upcaster que divide datos los adivina, y esa decisión queda escrita en el código para siempre.

</section>

<section class="step" data-title="Pureza" markdown="1">

## El upcaster tiene que ser puro

Los eventos viejos no tenían `placed_at`, y el esquema nuevo lo quiere. El upcaster tiene que rellenarlo con algo. Elige con qué, haz dos replays y compáralos.

<div class="lab" data-lab="pure"></div>

Cosas que probar:

- Con **`now()`**: cada replay da horas distintas. La proyección de hoy no es la de ayer, aunque partan de los mismos eventos.
- Con **`recorded_at`**: todos los replays son idénticos, porque la fecha sale del evento guardado.
- Con **`null`**: también es estable, pero has perdido información.

Esto enlaza con el primer post de la serie: una proyección tiene que ser **reproducible**. Si el upcaster consulta el reloj, un número aleatorio o una API externa, el *replay* deja de ser determinista y ya no puedes fiarte de reconstruir un estado.

```php
// ❌ cada replay produce un valor distinto
$event['data']['placed_at'] = (new DateTimeImmutable())->format('H:i:s');

// ✅ el mismo evento produce siempre el mismo resultado
$event['data']['placed_at'] = $event['recorded_at'];
```

La regla es que el upcaster sea una función **solo del evento guardado** (los datos y los metadatos). Sin reloj, sin azar, sin consultas al exterior. Si necesitas un valor externo, como un tipo de cambio de moneda, no es un upcaster: es una decisión que había que tomar **cuando se escribió el evento**.

</section>

<section class="step" data-title="Estrategia" markdown="1">

## Qué cambio, qué estrategia

No todos los cambios necesitan el mismo remedio. Elige un cambio y mira qué estrategias encajan:

<div class="lab" data-lab="strategy"></div>

Las reglas que salen de aquí:

1. **Nunca edites un evento en su sitio.** El historial es la fuente de verdad.
2. **Cambios compatibles** (añadir un campo opcional): un lector tolerante basta.
3. **Cambios estructurales** (renombrar, partir, cambiar de unidad): upcasting.
4. **Cambios de significado**: crea un **tipo de evento nuevo**. El pasado conserva su sentido, y el código nuevo escucha el tipo nuevo.

Cuando la cadena de upcasters se alarga, o leerla cuesta demasiado, puedes **migrar el store**: copiar los eventos a una tabla nueva ya transformados, **sin modificar los originales**. Así puedes verificar el resultado y volver atrás.

```sql
-- v1 → v3 de golpe, en una copia (los originales quedan intactos)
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

Fíjate en que `version` y `recorded_at` se copian **tal cual**: la posición en el stream y el momento original no cambian, solo la forma de los datos.

</section>

</div>

## Todo junto

Tres posts, tres capas: [orden y duplicados](../2026-12-proyectores-jugando/) en el proyector, [versión del agregado](../2026-12-version-agregado/) al escribir, y la versión de esquema aquí, al leer. Cada número resuelve un problema distinto. Lo importante es que no los mezcles, ni en el código ni en los nombres de las columnas.
