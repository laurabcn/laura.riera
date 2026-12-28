---
title: "Projectors idempotents, jugant"
date: 2026-12-28 09:00:00 +0100
topic: "Idempotència"
summary: "Tres laboratoris interactius: ordre, duplicats i desempat."
ref: projectors-play
tags: [event-sourcing, projectors, interactiu]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** tres targetes per entendre com un projector aguanta events desordenats, duplicats i empatats. A cada targeta hi ha un laboratori que pots trencar tu mateix.

## La pizzeria on tot arriba desordenat

Imagina una pizzeria. Cada comanda passa per tres moments, i cada moment és un **event**: **creada** (han demanat la pizza), **pagada** (la targeta ha passat) i **enviada** (el repartidor ha sortit).

Una pantalla a la cuina mostra l'estat actual de cada comanda. Aquesta pantalla és una **projecció**, i el programa que la manté és el **projector**: llegeix els events i es queda amb el més recent.

Fàcil, oi? El problema és que els events no arriben per un tub ordenat, sinó per un **broker** que els pot desordenar, duplicar o fer arribar amb la mateixa data. Anem per parts: fes servir **Següent** per avançar.

<div class="stepper" markdown="1">

<section class="step" data-title="Ordre" markdown="1">

## L'ordre: dos events, la mateixa data

**«Pagada» i «Enviada» passen al mateix segon** (el pagament s'aprova i el sistema d'enviaments reacciona a l'instant). Tens tres projectors que decideixen de maneres diferents qui guanya. L'estat final correcte és **enviada**, i l'ordre inicial és el natural, el més fàcil de tots.

<div class="lab" data-lab="reorder"></div>

Coses a provar:

- **Mira l'ordre original.** Els events arriben en l'ordre perfecte i, tot i això, «Compara només la data» falla. Per què? Pagada i Enviada tenen la mateixa data, la comparació és estricta (`<`), i el segon no s'imposa mai.
- **Intenta trobar un ordre on «L'últim que arriba guanya» acerti.** Pots, però només en dos ordres de sis: és sort, no disseny.
- **Prem «Prova els 6 ordres».** Només la tupla acaba sempre a «enviada».

No és només un error de pantalla: si reconstrueixes la projecció des de zero (un *replay*) i l'ordre canvia, l'estat final pot ser diferent. Una projecció ha de ser **reproduïble**.

**La idea que ho arregla:** quan la data empata, mira el camp següent. Compara una clau de tres camps, i cada camp només es mira si l'anterior ha empatat:

```sql
WHERE (order_projections.last_occurred_at,
       order_projections.last_sequence,
       order_projections.last_event_id)
    < (EXCLUDED.last_occurred_at,
       EXCLUDED.last_sequence,
       EXCLUDED.last_event_id)
```

</section>

<section class="step" data-title="Duplicats" markdown="1">

## Els duplicats: el cambrer que cobra dues vegades

Un cambrer apunta al compte de la taula cada pagament que li diuen. Si algú li repeteix «han pagat 50 €» dues vegades, i ell no s'adona que és el mateix pagament, apuntarà 100 €. Els brokers fan exactament això: per no perdre mai un missatge, prefereixen enviar-ne de més. Se'n diu *at-least-once*, «com a mínim un cop».

Un projector és **idempotent** quan reaplicar el mateix event no canvia res. Aquí hi ha dues projeccions alimentades pels mateixos events: un **comptador** i una **projecció d'estat**.

<div class="lab" data-lab="dedupe"></div>

Coses a provar:

1. Amb la defensa **desactivada**, entrega un pagament i reenvia'l uns quants cops. El comptador puja i puja; l'estat no canvia.
2. Activa la defensa i repeteix-ho. El duplicat s'ignora i el total és correcte.
3. Prem **🌪️ Caos**: cada pagament arriba entre 1 i 3 vegades i en ordre barrejat. Amb la defensa activada, el resultat sempre és 85 €.

La **projecció d'estat** no necessita defensa extra: com que la guarda és un `<` estricte, tornar a aplicar el mateix event no guanya mai. El **comptador** sí que la necessita, perquè sumar no és idempotent. La defensa és recordar els `event_id` ja vistos, **dins la mateixa transacció** que l'actualització:

```sql
BEGIN;

INSERT INTO processed_events (event_id, order_id, occurred_at, sequence_num, applied)
VALUES ($1, $2, $3, $4, FALSE)
ON CONFLICT (event_id) DO NOTHING
RETURNING event_id;
-- Cap fila retornada? Era un duplicat: ROLLBACK i fora.

-- ... aquí la teva actualització ...

COMMIT;
```

Confirma l'offset al broker **després** del `COMMIT`, i recorda que `processed_events` creix sense límit: decideix quant de temps cal recordar els ids.

</section>

<section class="step" data-title="Desempat" markdown="1">

## El desempat: tuples, rellotges i UUID

PostgreSQL compara una tupla com ordenaries paraules al diccionari: mires el primer camp; només si empaten passes al segon. Edita dos events, A i B, i fixa't que sempre es comproven **els dos ordres d'arribada**: un bon desempat dona el mateix guanyador en tots dos.

<div class="lab" data-lab="tuple"></div>

Tres escenaris predefinits, a provar en aquest ordre:

1. **Mateixa data.** Decideix la seqüència. Tot correcte.
2. **Empat total.** Data i seqüència iguals; decideix l'`id`. Fixa't en l'avís: tots els nodes trien el mateix guanyador, però el criteri és **arbitrari**. Prem 🎲 per canviar els ids i veuràs com el guanyador canvia sense cap raó de negoci.
3. **Rellotge desajustat.** L'event A té la data més alta, però la versió més baixa: la màquina que el va produir tenia el rellotge avançat. Amb la clau `(data, seq, id)` guanya A, que és l'equivocat. Canvia la clau a **«(seq, id) — versió de l'agregat»** i guanya B, el correcte.

Què en traiem:

- **Determinista no és correcte.** Un desempat per UUID evita que els nodes divergeixin, però no et diu quin dels dos events és «el bo».
- **El rellotge és el pitjor àrbitre.** Si els events són del mateix agregat, numera'ls (la **versió** de l'agregat: 1, 2, 3...) i ordena per això.
- **La `seq` ha de ser comparable.** L'offset d'un broker només té ordre dins d'una partició.
- **La guarda només és segura amb events d'estat complet.** Si un event és parcial, descartar-ne un d'antic pot fer perdre un camp que només ell portava.

</section>

</div>

## Tot junt

Ordre, duplicats i desempat, junts en una sola transacció de PostgreSQL, són la [versió de referència](../2026-12-projectors-idempotents/), amb el SQL complet, els comptadors i els matisos de concurrència.

Una advertència d'enginyeria: en un sol CTE l'`UPDATE` final no veu la fila que acaba d'inserir el CTE. Mantén la inserció de `processed_events` i la projecció com a **dues sentències** dins la transacció.
