---
title: "Quan l'esquema dels events canvia: upcasting"
date: 2026-12-28 11:00:00 +0100
topic: "Esquema"
summary: "Upcasters encadenats, per què han de ser purs i quina estratègia triar per a cada canvi."
ref: projectors-schema
tags: [event-sourcing, versionat, esquema, interactiu]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** els events no s'editen, però el seu esquema canvia. Un *upcaster* tradueix els events vells a la forma actual en llegir-los, i només és segur si és una funció pura. Tres targetes per veure-ho.

## Dos números que no s'han de confondre

Als posts anteriors hem parlat de la [versió de l'agregat](../2026-12-versio-agregat/): la posició d'un event dins del seu stream (`v1`, `v2`, `v3`...). Aquest post va d'una altra cosa: la **versió de l'esquema**, és a dir, la *forma* de les dades de l'event. A la base de dades els separaria amb noms diferents:

```sql
ALTER TABLE events
  ADD COLUMN schema_version SMALLINT    NOT NULL DEFAULT 1,
  ADD COLUMN recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now();
-- version        → on és l'event dins del stream
-- schema_version → quina forma tenen les seves dades
```

El problema: un event guardat fa un any **no es pot tocar**, però el codi d'avui espera dades noves. Al *replay* hi apareixen events de tots els temps barrejats.

<div class="stepper" markdown="1">

<section class="step" data-title="Upcasting" markdown="1">

## Un event, tres formes

`OrderPlaced` ha canviat dues vegades: a la **v2** el nom del client es va partir en `first_name` i `last_name`, i a la **v3** l'import va passar d'euros (amb decimals) a **cèntims enters**. El projector d'avui només entén la v3.

<div class="lab" data-lab="schema"></div>

Coses a provar:

1. **Sense cap upcaster**, només es llegeix l'event v4 (que ja va néixer a la v3). Els ingressos són 15 €, i la resta d'events s'ignoren amb un error.
2. Activa **només «v2 → v3»**. Els events v2 es llegeixen, però els v1 no: encara són a l'esquema v1.
3. Prova **només «v1 → v2»**. Ara cap event v1 es llegeix: queden a la v2, i el projector en vol la v3.
4. Activa **els dos**. Els upcasters s'**encadenen**: un event v1 passa per v1→v2 i després per v2→v3. Total correcte: 61,25 €.

Un upcaster és, simplement, una funció que fa un pas d'esquema a la lectura:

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

Cada `if` sap fer un sol salt, i la cadena fa la resta. Quan hi hagi una v4, hi afegeixes un bloc i no toques els altres.

**Atenció:** partir un nom pel primer espai és una **suposició**. «Maria del Carmen García» quedaria amb `last_name = "del Carmen García"`. Un upcaster que divideix dades les endevina, i aquesta decisió queda escrita al codi per sempre.

</section>

<section class="step" data-title="Puresa" markdown="1">

## L'upcaster ha de ser pur

Els events vells no tenien `placed_at`, i l'esquema nou el vol. L'upcaster l'ha d'omplir amb alguna cosa. Tria què, fes dos replays i compara'ls.

<div class="lab" data-lab="pure"></div>

Coses a provar:

- Amb **`now()`**: cada replay dona hores diferents. La projecció d'avui no és la d'ahir, tot i partir dels mateixos events.
- Amb **`recorded_at`**: tots els replays són idèntics, perquè la data surt de l'event guardat.
- Amb **`null`**: també és estable, però has perdut informació.

Això enllaça amb el primer post de la sèrie: una projecció ha de ser **reproduïble**. Si l'upcaster consulta el rellotge, un número aleatori o una API externa, el *replay* deixa de ser determinista i ja no pots confiar en reconstruir un estat.

```php
// ❌ cada replay produeix un valor diferent
$event['data']['placed_at'] = (new DateTimeImmutable())->format('H:i:s');

// ✅ el mateix event produeix sempre el mateix resultat
$event['data']['placed_at'] = $event['recorded_at'];
```

La regla és que l'upcaster ha de ser una funció **només de l'event guardat** (les dades i les metadades). Sense rellotge, sense atzar, sense consultes a fora. Si necessites un valor extern, com un tipus de canvi de moneda, no és un upcaster: és una decisió que s'havia de prendre **quan es va escriure l'event**.

</section>

<section class="step" data-title="Estratègia" markdown="1">

## Quin canvi, quina estratègia

No tots els canvis necessiten el mateix remei. Tria un canvi i mira quines estratègies hi encaixen:

<div class="lab" data-lab="strategy"></div>

Les regles que en surten:

1. **Mai edites un event al seu lloc.** L'historial és la font de veritat.
2. **Canvis compatibles** (afegir un camp opcional): un lector tolerant n'hi ha prou.
3. **Canvis estructurals** (renombrar, partir, canviar d'unitat): upcasting.
4. **Canvis de significat**: crea un **tipus d'event nou**. El passat conserva el seu sentit, i el codi nou escolta el tipus nou.

Quan la cadena d'upcasters es fa llarga, o llegir-la costa massa, pots **migrar l'store**: copiar els events a una taula nova ja transformats, **sense modificar els originals**. Així pots verificar el resultat i tornar enrere.

```sql
-- v1 → v3 de cop, en una còpia (els originals queden intactes)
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

Fixa't que `version` i `recorded_at` es copien **tal qual**: la posició a l'stream i el moment original no canvien, només la forma de les dades.

</section>

</div>

## Tot junt

Tres posts, tres capes: [ordre i duplicats](../2026-12-projectors-jugant/) al projector, [versió de l'agregat](../2026-12-versio-agregat/) a l'escriptura, i la versió d'esquema aquí, a la lectura. Cada número resol un problema diferent. L'important és que no els barregis, ni al codi ni als noms de les columnes.
