---
layout: note
title: "El cambrer que cobra dues vegades"
date: 2026-12-28 09:10:00 +0100
tags: [event-sourcing, idempotencia, interactiu]
series: projectors
series_title: "Projectors idempotents, jugant · 2 de 3"
scripts: [/assets/js/projector-lab.js]
---

> **TL;DR:** un broker entrega «com a mínim un cop», o sigui que de vegades en entrega dos. Una projecció d'estat ho aguanta gairebé gratis; un comptador no. Per al comptador, necessites recordar quins events ja has vist.

## El cambrer despistat

Un cambrer apunta al compte de la taula cada pagament que li diuen. Si algú li repeteix «han pagat 50 €» dues vegades, i ell no s'adona que és el mateix pagament, apuntarà 100 €. El client, amb raó, no està content.

Els brokers fan exactament això. Per no perdre mai un missatge, prefereixen enviar-ne de més: si no reben la confirmació, **reenvien**. Se'n diu *at-least-once*, «com a mínim un cop».

Un projector és **idempotent** quan reaplicar el mateix event no canvia res.

## Prova-ho tu

Aquí hi ha dues projeccions alimentades pels mateixos events: un **comptador** (suma els imports) i una **projecció d'estat** (guarda l'últim pagament). Entrega events, reenvia duplicats, i activa o desactiva la defensa.

<div class="lab" data-lab="dedupe"></div>

Coses a provar:

1. Amb la defensa **desactivada**, entrega un pagament i reenvia'l uns quants cops. El comptador puja i puja; l'estat no canvia.
2. Activa la defensa i repeteix-ho. El duplicat s'ignora i el total és correcte.
3. Prem **🌪️ Caos**: cada pagament arriba entre 1 i 3 vegades i en ordre barrejat. Amb la defensa activada, el resultat sempre és 85 €.

## Què ha passat

La **projecció d'estat** no necessita defensa extra. Com que la guarda és un `<` estricte, tornar a aplicar el mateix event dona una clau igual a l'actual i no guanya mai. Ja és idempotent.

El **comptador** sí que la necessita. Sumar no és idempotent: `total + 50` dos cops és `total + 100`. La defensa és recordar els `event_id` ja vistos en una taula, i fer-ho **dins la mateixa transacció** que l'actualització:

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

Si la inserció i l'actualització no van juntes, un error enmig et deixa un event marcat com a vist però no aplicat, o aplicat però no marcat. Atòmics, o res.

Dues coses més que et cal saber:

- **Confirma l'offset al broker després del `COMMIT`.** Si el confirmes abans i el projector cau a mig camí, perds l'event.
- **`processed_events` creix sense límit.** Decideix quant de temps cal recordar els ids i esborra els vells, o particiona la taula.

## Pròxima parada

Falta un detall que ens hem saltat: què guanya quan dos events tenen la mateixa data **i** la mateixa seqüència? I pots refiar-te del rellotge?

→ Al [post final](../2026-12-desempat-tuples/) hi ha un desempat.

*Tot el SQL junt, a la [versió de referència](../2026-12-projectors-idempotents/).*
