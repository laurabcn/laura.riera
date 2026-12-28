---
layout: note
title: "Dos events, la mateixa data: qui guanya?"
date: 2026-12-28 09:00:00 +0100
tags: [event-sourcing, projectors, interactiu]
series: projectors
series_title: "Projectors idempotents, jugant · 1 de 3"
scripts: [/assets/js/projector-lab.js]
---

> **TL;DR:** si el teu projector decideix qui guanya mirant només la data, dos events amb la mateixa data poden donar estats diferents segons l'ordre d'arribada. Aquí ho pots trencar tu mateix.

## La pizzeria on tot arriba desordenat

Imagina una pizzeria. Cada comanda passa per tres moments, i cada moment és un **event**:

1. **Creada**: han demanat la pizza.
2. **Pagada**: la targeta ha passat.
3. **Enviada**: el repartidor ha sortit.

Una pantalla a la cuina mostra l'estat actual de cada comanda. Aquesta pantalla és una **projecció**, i el programa que la manté és el **projector**: llegeix els events i es queda amb el més recent.

Fàcil, oi? El problema és que els events no arriben per un tub ordenat. Arriben per un broker que pot desordenar-los, i a més **«Pagada» i «Enviada» passen al mateix segon** (el pagament s'aprova i el sistema d'enviaments reacciona a l'instant).

## Prova-ho tu

Tens tres events i tres projectors que decideixen de maneres diferents qui guanya. L'estat correcte final és **enviada**. L'ordre inicial és el natural, que és el més fàcil de tots.

<div class="lab" data-lab="reorder"></div>

Coses a provar:

- **Mira l'ordre original.** Els events arriben en l'ordre perfecte i, tot i això, «Compara només la data» falla. Per què? Pagada i Enviada tenen la mateixa data, la comparació és estricta (`<`), i el segon no s'imposa mai.
- **Intenta trobar un ordre on «L'últim que arriba guanya» acerti.** Pots, però només en dos ordres de sis: és sort, no disseny.
- **Prem «Prova els 6 ordres».** Només la tupla acaba sempre a «enviada».

## Per què és greu

No és només un error de pantalla. Si reconstrueixes la projecció des de zero (un *replay*) i l'ordre d'arribada canvia, l'estat final pot ser diferent del d'abans. Una projecció ha de ser **reproduïble**: el mateix registre d'events ha de donar sempre el mateix estat.

## La idea que ho arregla

Quan la data empata, mira el camp següent. Compara una **clau** de tres camps, i cada camp només es mira si l'anterior ha empatat. Això és el que fa la tercera targeta:

```sql
WHERE (order_projections.last_occurred_at,
       order_projections.last_sequence,
       order_projections.last_event_id)
    < (EXCLUDED.last_occurred_at,
       EXCLUDED.last_sequence,
       EXCLUDED.last_event_id)
```

PostgreSQL compara les tuples camp a camp, d'esquerra a dreta. Si dos events empaten en data, decideix la seqüència; si també empaten en seqüència, decideix l'`event_id`.

## I ara què?

Ja hem resolt l'ordre. Però queda un enemic: el broker també pot entregar el **mateix** event dues vegades. Què passa si un pagament de 50 € es processa dos cops?

→ Al [següent post](../2026-12-cambrer-idempotencia/) hi ha un cambrer que cobra dues vegades.

*Si vols tot el SQL junt, i els matisos, hi ha la [versió de referència](../2026-12-projectors-idempotents/).*
