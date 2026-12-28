---
title: "La versió de l'agregat: idempotència a l'escriptura"
date: 2026-12-28 10:00:00 +0100
topic: "Versionat"
summary: "Concurrència optimista, comandes que es poden reintentar i projectors que detecten forats."
ref: projectors-versions
tags: [event-sourcing, versionat, idempotencia, interactiu]
scripts: [/assets/js/projector-lab.js, /assets/js/steps.js]
---

> **TL;DR:** un número de versió per agregat serveix per tres coses: detectar conflictes d'escriptura, fer que reintentar una comanda sigui segur, i que el projector sàpiga exactament què li falta. Tres targetes, tres laboratoris.

## Un número que creix de un en un

Al [post anterior](../2026-12-projectors-jugant/) acabàvem dient que, si pots, ordenis per la **versió de l'agregat** i no pel rellotge. Aquí veiem per què val tant.

Cada comanda de la pizzeria és un **stream** d'events: `v1 Creada`, `v2 Línia afegida`, `v3 Pagada`... Cada event nou rep la versió següent, sense salts. Aquest número, tan petit, resol problemes tant a l'escriptura (l'*event store*) com a la lectura (els projectors).

<div class="stepper" markdown="1">

<section class="step" data-title="Concurrència" markdown="1">

## Dos clients, una mateixa versió

Dos empleats obren la mateixa comanda quan és a la v2 i decideixen coses incompatibles: un la vol **pagar** i l'altre **cancel·lar**. Cap dels dos sap que l'altre hi treballa.

<div class="lab" data-lab="append"></div>

Coses a provar:

1. Amb la comprovació **desactivada**, envia A i després B. Els dos events entren: la comanda queda **pagada i cancel·lada alhora**.
2. Prem **↺ Reinicia**, activa `expected_version` i repeteix-ho. El segon rep un **conflicte**: esperava v2, però el stream ja és a v3.
3. Prem «↻ B rellegeix» i torna a enviar B. Ara veu que la comanda ja és pagada i pot decidir amb coneixement de causa.

Això és la **concurrència optimista**: no bloqueges res, i el que escriu després ho detecta. El que perd **no s'escriu mai** a l'stream: la base de dades el rebutja. El client rep el conflicte, rellegeix l'estat i decideix de nou, així que no es perd ni es duplica res.

A PostgreSQL ho fa gratis una clau primària:

```sql
CREATE TABLE events (
    stream_id   UUID    NOT NULL,
    version     INTEGER NOT NULL,
    type        TEXT    NOT NULL,
    data        JSONB   NOT NULL,
    command_id  UUID    NOT NULL,
    PRIMARY KEY (stream_id, version)
);

-- El client diu: «jo he llegit fins a la v2»
INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5);
-- Si algú ja ha escrit la v3: unique_violation (23505) → conflicte
```

Ningú no ha de recordar fer cap comprovació: la base de dades no deixa que dos events ocupin la mateixa versió.

</section>

<section class="step" data-title="Reintents" markdown="1">

## El client que reintenta

Les xarxes fallen. El client envia «Paga», el servidor l'aplica, però la **resposta es perd**. El client no sap res: només veu un timeout. Què fa? Reintenta, que és el sensat.

<div class="lab" data-lab="retry"></div>

Prova les quatre combinacions de defenses (recorda reiniciar entre cadascuna): envia «Paga» i després reintenta.

- **Cap defensa:** el reintent s'afegeix com un segon event. **Cobrat dues vegades.**
- **Només `expected_version`:** el reintent s'estavella contra la v3. No es cobra dues vegades, però el client rep un conflicte i **no pot saber** si aquest conflicte és el seu propi èxit o l'obra d'algú altre.
- **Amb el `command_id` a l'event:** el servidor reconeix la comanda i respon «ja aplicada, v3». El client ja sap que va bé.

En els casos que funcionen bé **no s'afegeix mai un segon event**. Amb `command_id`, el reintent no escriu res: el servidor només retorna la versió de l'event que ja existia.

La versió sola no fa idempotents les comandes: detecta conflictes, però no distingeix un reintent d'un competidor. Per això cal un identificador de comanda, desat **dins l'event** i amb una restricció d'unicitat:

```sql
ALTER TABLE events
  ADD CONSTRAINT events_command_uniq UNIQUE (stream_id, command_id);

INSERT INTO events (stream_id, version, type, data, command_id)
VALUES ($1, $2 + 1, $3, $4, $5)
ON CONFLICT (stream_id, command_id) DO NOTHING
RETURNING version;
-- Cap fila? Aquesta comanda ja s'havia aplicat:
--   SELECT version FROM events WHERE stream_id = $1 AND command_id = $5;
--   i respon èxit amb aquesta versió.
```

Un detall que he comprovat amb PostgreSQL 16: amb `ON CONFLICT (stream_id, command_id) DO NOTHING`, el reintent de la mateixa comanda no falla, però una comanda **diferent** que intenta la mateixa versió sí que llança `unique_violation`. Exactament el que vols: l'èxit repetit és silenciós, el conflicte real no.

</section>

<section class="step" data-title="Forats" markdown="1">

## El projector que sap què li falta

Fins ara la versió ha ordenat les escriptures. Però també és un regal per als projectors: com que els números són **consecutius**, un projector pot saber exactament si el següent event és el que toca.

Aquí cinc events d'un mateix agregat sumen 100 €. Tres projectors els reben:

<div class="lab" data-lab="gap"></div>

Coses a provar, una per una:

1. **Barreja** l'arribada. «Descarta si v ≤ última» perd imports: un event antic arriba tard i es llença. «Suma-ho tot» i l'**estricte** acerten.
2. Activa el **duplicat de v2**. «Suma-ho tot» s'infla fins a 120 €.
3. Activa **«Perd v3 pel camí»**. Els dos primers projectors donen un total equivocat i **ningú no s'adona**. L'estricte mostra «⏳ falta v3: ho sap i espera».

### Llegeix el rastre

Sota cada projector hi ha el **rastre**: què ha fet amb cada event que li ha arribat. Això és el que significa cada línia:

- ✅ **aplicat**: l'event s'ha sumat.
- ✅ **duplicat ignorat**: aquesta versió ja s'havia aplicat (o ja era aparcada). No fa res, i és correcte.
- ⏳ **aparcat, espera vN**: ha arribat massa d'hora, perquè la seva versió és més gran que l'última + 1. Es guarda fins que arribi el que falta.
- ✅ **aplicat des de l'aparcament**: l'event aparcat ja ha pogut entrar, perquè ha arribat l'event que li faltava.
- ❌ **descartat: arriba tard, import perdut**: un event antic que arriba després d'un de més nou. «Descarta si v ≤ última» el llença, i amb ell els seus imports.
- **descartat: era un duplicat (inofensiu)**: aquest mateix projector llença també els duplicats. El problema és que **no els sap distingir** d'un event antic: tots dos tenen una versió ≤ l'última.
- ❌ **sumat dues vegades**: «Suma-ho tot» no mira versions, i el duplicat infla el total.

Un exemple: arriben v1, v2, v4, v3 i v5. «Descarta» aplica v1, v2 i v4, i quan arriba v3 (que és ≤ 4) el llença: **perd 5 €**. L'estricte aplica v1 i v2, **aparca v4** perquè falta v3, aplica v3 quan arriba i **llavors** treu v4 de l'aparcament. El resultat final és el mateix que si haguessin arribat en ordre.

La regla estricta és molt simple: només aplico l'event si la seva versió és **l'última + 1**. Si és menor o igual, és un duplicat; si és major, hi ha un forat i l'aparco.

```sql
UPDATE order_projections
SET status       = $3,
    total_cents  = total_cents + $4,
    last_version = $2
WHERE order_id = $1
  AND last_version = $2 - 1;
-- 1 fila  → aplicat.
-- 0 files → duplicat ($2 <= last_version) o forat ($2 > last_version + 1):
--           mira last_version per distingir-ho i aparca o reencua l'event.
```

I això fa una cosa que no esperaves: a **un agregat**, la versió fa de `processed_events`. La mateixa comparació detecta duplicats, imposa l'ordre i evita que un comptador s'infli, sense cap taula extra de ids vistos.

Dues advertències:

- **Només val dins d'un mateix stream.** La versió ordena els events d'un agregat, no els de tot el sistema.
- **Un forat per sempre és una alerta**, no una cosa a ignorar: un event que no arriba mai vol dir que alguna cosa s'ha perdut al camí.

</section>

</div>

## Tot junt

Escrivint: `PRIMARY KEY (stream_id, version)` detecta conflictes i `UNIQUE (stream_id, command_id)` fa idempotents els reintents. Llegint: `last_version = $2 - 1` ordena, desduplica i detecta forats. Un mateix número, tres feines.

I el que queda per a un altre post: què passa quan **l'esquema** dels events canvia (la v1 d'un event no té els mateixos camps que la v2) i el projector ha de fer un replay amb events de tots dos mons.
