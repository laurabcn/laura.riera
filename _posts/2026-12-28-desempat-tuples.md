---
layout: note
title: "Desempat: tuples, rellotges i UUID"
date: 2026-12-28 09:20:00 +0100
tags: [event-sourcing, postgresql, interactiu]
series: projectors
series_title: "Projectors idempotents, jugant · 3 de 3"
scripts: [/assets/js/projector-lab.js]
---

> **TL;DR:** comparar tuples resol l'ordre i fa que tots els nodes convergeixin. Però «convergir» no vol dir «tenir raó». Si pots, ordena per versió de l'agregat, no per rellotge.

## Com compara PostgreSQL una tupla

És com ordenar paraules al diccionari: mires la primera lletra; només si empaten passes a la segona. Amb `(data, seq, id)`, mira la data; només si empaten, la seqüència; només si també empaten, l'`id`.

## Prova-ho tu

Edita dos events, A i B, i veuràs el pas a pas de la comparació. I fixa't que sempre es comproven **els dos ordres d'arribada**: un bon desempat dona el mateix guanyador en tots dos.

<div class="lab" data-lab="tuple"></div>

Tres escenaris predefinits, a provar en aquest ordre:

1. **Mateixa data.** Decideix la seqüència. Tot correcte.
2. **Empat total.** Data i seqüència iguals; decideix l'`id`. Fixa't en l'avís: tots els nodes trien el mateix guanyador, però el criteri és **arbitrari**. Prem 🎲 per canviar els ids i veuràs com el guanyador canvia sense cap raó de negoci.
3. **Rellotge desajustat.** L'event A té la data més alta, però la versió més baixa: la màquina que el va produir tenia el rellotge avançat. Amb la clau `(data, seq, id)` guanya A, que és l'equivocat. Canvia la clau a **«(seq, id) — versió de l'agregat»** i guanya B, el correcte.

## Què en traiem

- **Determinista no és correcte.** Un desempat per UUID evita que els nodes divergeixin, però no et diu quin dels dos events és «el bo». Si t'hi trobes sovint, pregunta't quin ordre de domini t'has deixat.
- **El rellotge és el pitjor àrbitre.** Cada màquina té el seu, i van desajustats. Si els events són del mateix agregat, numera'ls (la **versió** de l'agregat: 1, 2, 3...) i ordena per això.
- **La `seq` ha de ser comparable.** L'offset d'un broker només té ordre dins d'una partició. No el facis servir com si fos un ordre global.
- **La guarda només és segura amb events d'estat complet.** Si un event és parcial (només porta el camp que canvia), descartar-ne un d'antic pot fer perdre un camp que només ell portava.

## Aquí ho tens tot

Ordre (post 1), duplicats (post 2) i desempat (aquest). Junt, en una sola transacció de PostgreSQL, són la [versió de referència](../2026-12-projectors-idempotents/), amb el SQL complet, els comptadors i els matisos de concurrència.

I una advertència d'enginyeria: en un sol CTE l'`UPDATE` final no veu la fila que acaba d'inserir el CTE. Mantén la inserció de `processed_events` i la projecció com a **dues sentències** dins la transacció.
