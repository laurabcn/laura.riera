/* Laboratoris interactius de la sèrie "Projectors idempotents" (ca · es · en).
 * JavaScript pla, sense dependències. Cada laboratori es munta sobre un
 * <div data-lab="reorder|dedupe|tuple"></div> i agafa l'idioma de <html lang>.
 * El model (estratègies, permutacions) és pur i es pot provar amb node. */
(function (root) {
  'use strict';

  /* ================= MODEL (sense DOM, sense text) ================= */

  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /* Clau d'ordre completa: (data, seq, id). Les hores són "HH:MM:SS" i els
   * ids hex en minúscula, així que la comparació de text és la correcta. */
  function compareKey(a, b) { return cmp(a.at, b.at) || cmp(a.seq, b.seq) || cmp(a.id, b.id); }
  /* Clau per versió d'agregat: (seq, id). La data no hi intervé. */
  function compareVersion(a, b) { return cmp(a.seq, b.seq) || cmp(a.id, b.id); }

  var STRATEGIES = {
    arrival: {
      sql: 'DO UPDATE SET status = EXCLUDED.status\n-- no guard',
      wins: function () { return true; }
    },
    date: {
      sql: 'WHERE last_occurred_at\n    < EXCLUDED.last_occurred_at',
      wins: function (s, e) { return !s || e.at > s.at; }
    },
    tuple: {
      sql: 'WHERE (last_occurred_at, last_sequence, last_event_id)\n    < (EXCLUDED.last_occurred_at, …)',
      wins: function (s, e) { return !s || compareKey(s, e) < 0; }
    }
  };

  /* Aplica els events en ordre d'arribada. L'estat és l'últim event guanyador. */
  function project(strategy, events) {
    var state = null, log = [];
    events.forEach(function (e) {
      var applied = STRATEGIES[strategy].wins(state, e);
      if (applied) { state = e; }
      log.push({ event: e, applied: applied });
    });
    return { state: state, log: log };
  }

  function permutations(arr) {
    if (arr.length <= 1) { return [arr.slice()]; }
    var out = [];
    arr.forEach(function (x, i) {
      var rest = arr.slice(0, i).concat(arr.slice(i + 1));
      permutations(rest).forEach(function (p) { out.push([x].concat(p)); });
    });
    return out;
  }

  /* Projector de comptador: suma l'import; amb dedupe ignora event_ids repetits.
   * Retorna 'applied' o 'duplicate'. */
  function applyCounter(model, e, dedupe) {
    if (dedupe && model.seen[e.id]) { return 'duplicate'; }
    model.seen[e.id] = true;
    model.total += e.amount;
    return 'applied';
  }


  /* Event store amb versions (concurrència optimista). La versió actual és stream.length. */
  function appendEvent(stream, evt, expected, check) {
    var cur = stream.length;
    if (check && expected !== cur) { return { ok: false, actual: cur }; }
    var e = { v: cur + 1, type: evt.type, cmd: evt.cmd };
    stream.push(e);
    return { ok: true, version: e.v };
  }
  /* Gestiona una comanda amb defenses opcionals: opts.check (expected_version) i opts.idem (command_id). */
  function handleCommand(stream, cmd, opts) {
    if (opts.idem) {
      for (var i = 0; i < stream.length; i++) {
        if (stream[i].cmd === cmd.id) { return { ok: true, version: stream[i].v, already: true }; }
      }
    }
    return appendEvent(stream, { type: cmd.type, cmd: cmd.id }, cmd.expected, opts.check);
  }
  /* Projector de comptador sobre events versionats d'un agregat. */
  var VERSIONED = [
    { v: 1, amount: 10 }, { v: 2, amount: 20 }, { v: 3, amount: 5 }, { v: 4, amount: 15 }, { v: 5, amount: 50 },
    { v: 2, amount: 20, dup: true }
  ];
  var VERSIONED_TOTAL = 100;
  function runVersioned(strategy, arrivals) {
    var total = 0, last = 0, buf = {}, seen = {}, trace = [];
    arrivals.forEach(function (e) {
      var t = { v: e.v, fate: '' }, before = !!seen[e.v];
      seen[e.v] = true; trace.push(t);
      if (strategy === 'sum') { total += e.amount; t.fate = before ? 'double' : 'applied'; }
      else if (strategy === 'discard') {
        if (e.v > last) { total += e.amount; last = e.v; t.fate = 'applied'; }
        else { t.fate = before ? 'discardedDup' : 'discardedLate'; }
      } else {
        if (e.v <= last || buf[e.v]) { t.fate = 'duplicate'; return; }
        buf[e.v] = { e: e, t: t }; t.fate = 'parked'; t.waitFor = last + 1;
        while (buf[last + 1]) {
          var x = buf[last + 1];
          total += x.e.amount; x.t.fate = x.t === t ? 'applied' : 'appliedBuffer';
          delete buf[last + 1]; last++;
        }
      }
    });
    var waiting = (strategy === 'strict' && Object.keys(buf).length) ? last + 1 : null;
    return { total: total, last: last, waiting: waiting, trace: trace };
  }

  /* Esquema d'events: OrderPlaced v1 → v2 → v3. */
  var SCHEMA_EVENTS = [
    { v: 1, sv: 1, data: { customer: 'Anna Puig', total: 12.5 } },
    { v: 2, sv: 1, data: { customer: 'Pau Roca', total: 8 } },
    { v: 3, sv: 2, data: { first_name: 'Marta', last_name: 'Vila', total: 20.25 } },
    { v: 4, sv: 3, data: { first_name: 'Jordi', last_name: 'Mas', total_cents: 1500 } },
    { v: 5, sv: 2, data: { first_name: 'Núria', last_name: 'Font', total: 5.5 } }
  ];
  var SCHEMA_TOTAL = 6125;
  /* on = { u12: bool, u23: bool }: quins upcasters estan activats. */
  function upcast(e, on) {
    var sv = e.sv, d = e.data;
    if (sv === 1 && on.u12) {
      var i = d.customer.indexOf(' ');
      d = { first_name: i < 0 ? d.customer : d.customer.slice(0, i), last_name: i < 0 ? '' : d.customer.slice(i + 1), total: d.total };
      sv = 2;
    }
    if (sv === 2 && on.u23) {
      d = { first_name: d.first_name, last_name: d.last_name, total_cents: Math.round(d.total * 100) };
      sv = 3;
    }
    return { v: e.v, sv: sv, data: d };
  }
  /* Un projector que només entén l'esquema v3. */
  function projectSchema(on) {
    var rows = [], total = 0;
    SCHEMA_EVENTS.forEach(function (e) {
      var u = upcast(e, on), ok = u.sv === 3;
      if (ok) { total += u.data.total_cents; }
      rows.push({ v: e.v, from: e.sv, to: u.sv, ok: ok, data: u.data });
    });
    return { rows: rows, total: total };
  }
  /* Upcaster que ha d'omplir placed_at, que els events vells no tenen. */
  var PURE_EVENTS = [{ v: 1, recorded: '09:12:01' }, { v: 2, recorded: '09:15:44' }, { v: 3, recorded: '09:20:10' }];
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clockAt(n) { var t = 36000 + n * 83; return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor(t / 60) % 60) + ':' + pad2(t % 60); }
  function placedAt(strategy, e, replayN) {
    if (strategy === 'now') { return clockAt(replayN); }
    if (strategy === 'recorded') { return e.recorded; }
    return null;
  }
  function replayPlacedAt(strategy, replayN) {
    return PURE_EVENTS.map(function (e) { return placedAt(strategy, e, replayN); });
  }
  /* Matriu «tipus de canvi × estratègia»: ok | warn | ko. */
  var CHANGES = ['add', 'rename', 'split', 'meaning'];
  var VERDICT = {
    add:     { tolerant: 'ok',   upcast: 'ok',   newtype: 'warn' },
    rename:  { tolerant: 'warn', upcast: 'ok',   newtype: 'warn' },
    split:   { tolerant: 'ko',   upcast: 'warn', newtype: 'warn' },
    meaning: { tolerant: 'ko',   upcast: 'ko',   newtype: 'ok' }
  };

  var api = {
    SCHEMA_EVENTS: SCHEMA_EVENTS, SCHEMA_TOTAL: SCHEMA_TOTAL, upcast: upcast, projectSchema: projectSchema,
    replayPlacedAt: replayPlacedAt, VERDICT: VERDICT, CHANGES: CHANGES,
    appendEvent: appendEvent, handleCommand: handleCommand, runVersioned: runVersioned, VERSIONED: VERSIONED,
    STRATEGIES: STRATEGIES, project: project, permutations: permutations,
    compareKey: compareKey, compareVersion: compareVersion, applyCounter: applyCounter
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof document === 'undefined') { return; }

  /* ================= TEXTOS ================= */

  var TEXT = {
    ca: {
      lab: 'laboratori',
      strategy: { arrival: "L'últim que arriba guanya", date: 'Compara només la data', tuple: 'Tupla (data, seq, id)' },
      ev: { created: 'Comanda creada', paid: 'Pagament rebut', shipped: 'Comanda enviada' },
      short: { created: 'Creada', paid: 'Pagada', shipped: 'Enviada' },
      status: { created: 'creada', paid: 'pagada', shipped: 'enviada' },
      reorderHint: "Reordena l'arribada dels events amb ▲ ▼ i mira què en fa cada projector.",
      shuffle: '🎲 Barreja', original: '↺ Ordre original', testAll: '🧪 Prova els 6 ordres',
      finalState: 'Estat final: ', correct: 'correcte', shouldBe: function (s) { return 'hauria de ser «' + s + '»'; },
      arrivalOrder: "Ordre d'arribada", hits: 'Encerts',
      payLabel: 'Pagament de ', money: function (n) { return n + ' €'; },
      dedupeHint: 'El broker entrega «com a mínim un cop». Entrega events, reenvia duplicats i activa la defensa.',
      dedupeBy: 'Deduplicar per',
      next: '📨 Entrega el següent', dup: '🔁 Reenvia un duplicat', chaos: '🌪️ Caos', reset: '↺ Reinicia',
      counterTitle: 'Comptador (total += import)', expected: 'esperat', overcharged: 'cobrat de més',
      stateTitle: "Projecció d'estat (últim pagament)", idempotent: 'idempotent per naturalesa',
      noMore: '— no queden events nous; prova de reenviar-ne algun —', nothingYet: "— encara no s'ha lliurat res —",
      applied: 'aplicat', duplicate: 'duplicat ignorat',
      tupleHint: 'Edita dos events i mira com es comparen. Prova els escenaris predefinits.',
      presets: { mateixa: 'Mateixa data', empat: 'Empat total', rellotge: 'Rellotge desajustat' },
      keyLabel: "Clau d'ordre: ", keyTuple: '(data, seq, id)', keyVersion: "(seq, id) — versió de l'agregat",
      eventWord: 'Event ', fields: { at: 'data', seq: 'seq', id: 'id' },
      stepsTitle: 'Comparació camp a camp',
      tie: 'empat, passem al camp següent', wins: function (x) { return "guanya l'event " + x; },
      identical: '⚠️ Els dos events són idèntics a la clau: no hi ha guanyador, i és el mateix event reenviat.',
      arrAB: 'Arriba A→B: guanya ', arrBA: ' · arriba B→A: guanya ', converges: 'convergeix', diverges: 'divergeix',
      uuidWarn: "⚠️ Ho ha decidit l'UUID. És determinista, però arbitrari: tots els nodes trien el mateix guanyador, i no hi ha cap garantia que sigui el que el negoci esperava.",
      clockWarn: "⚠️ El rellotge i la versió no coincideixen: guanya l'event amb la data més alta, tot i tenir la versió més baixa. Prova la clau «versió de l'agregat»."
    },
    es: {
      lab: 'laboratorio',
      strategy: { arrival: 'El último en llegar gana', date: 'Compara solo la fecha', tuple: 'Tupla (fecha, seq, id)' },
      ev: { created: 'Pedido creado', paid: 'Pago recibido', shipped: 'Pedido enviado' },
      short: { created: 'Creado', paid: 'Pagado', shipped: 'Enviado' },
      status: { created: 'creado', paid: 'pagado', shipped: 'enviado' },
      reorderHint: 'Reordena la llegada de los eventos con ▲ ▼ y mira qué hace cada proyector.',
      shuffle: '🎲 Mezcla', original: '↺ Orden original', testAll: '🧪 Prueba los 6 órdenes',
      finalState: 'Estado final: ', correct: 'correcto', shouldBe: function (s) { return 'debería ser «' + s + '»'; },
      arrivalOrder: 'Orden de llegada', hits: 'Aciertos',
      payLabel: 'Pago de ', money: function (n) { return n + ' €'; },
      dedupeHint: 'El broker entrega «al menos una vez». Entrega eventos, reenvía duplicados y activa la defensa.',
      dedupeBy: 'Deduplicar por',
      next: '📨 Entrega el siguiente', dup: '🔁 Reenvía un duplicado', chaos: '🌪️ Caos', reset: '↺ Reinicia',
      counterTitle: 'Contador (total += importe)', expected: 'esperado', overcharged: 'cobrado de más',
      stateTitle: 'Proyección de estado (último pago)', idempotent: 'idempotente por naturaleza',
      noMore: '— no quedan eventos nuevos; prueba a reenviar alguno —', nothingYet: '— todavía no se ha entregado nada —',
      applied: 'aplicado', duplicate: 'duplicado ignorado',
      tupleHint: 'Edita dos eventos y mira cómo se comparan. Prueba los escenarios predefinidos.',
      presets: { mateixa: 'Misma fecha', empat: 'Empate total', rellotge: 'Reloj desajustado' },
      keyLabel: 'Clave de orden: ', keyTuple: '(fecha, seq, id)', keyVersion: '(seq, id) — versión del agregado',
      eventWord: 'Evento ', fields: { at: 'fecha', seq: 'seq', id: 'id' },
      stepsTitle: 'Comparación campo a campo',
      tie: 'empate, pasamos al siguiente campo', wins: function (x) { return 'gana el evento ' + x; },
      identical: '⚠️ Los dos eventos son idénticos en la clave: no hay ganador, y es el mismo evento reenviado.',
      arrAB: 'Llega A→B: gana ', arrBA: ' · llega B→A: gana ', converges: 'converge', diverges: 'diverge',
      uuidWarn: '⚠️ Lo ha decidido el UUID. Es determinista, pero arbitrario: todos los nodos eligen el mismo ganador, y nada garantiza que sea el que el negocio esperaba.',
      clockWarn: '⚠️ El reloj y la versión no coinciden: gana el evento con la fecha más alta aunque tenga la versión más baja. Prueba la clave «versión del agregado».'
    },
    en: {
      lab: 'lab',
      strategy: { arrival: 'Last to arrive wins', date: 'Compare date only', tuple: 'Tuple (date, seq, id)' },
      ev: { created: 'Order created', paid: 'Payment received', shipped: 'Order shipped' },
      short: { created: 'Created', paid: 'Paid', shipped: 'Shipped' },
      status: { created: 'created', paid: 'paid', shipped: 'shipped' },
      reorderHint: 'Reorder the arrival of the events with ▲ ▼ and see what each projector does.',
      shuffle: '🎲 Shuffle', original: '↺ Original order', testAll: '🧪 Try all 6 orders',
      finalState: 'Final state: ', correct: 'correct', shouldBe: function (s) { return 'should be “' + s + '”'; },
      arrivalOrder: 'Arrival order', hits: 'Hits',
      payLabel: 'Payment of ', money: function (n) { return '€' + n; },
      dedupeHint: 'The broker delivers “at least once”. Deliver events, resend duplicates and switch the defence on.',
      dedupeBy: 'Deduplicate by',
      next: '📨 Deliver next', dup: '🔁 Resend a duplicate', chaos: '🌪️ Chaos', reset: '↺ Reset',
      counterTitle: 'Counter (total += amount)', expected: 'expected', overcharged: 'overcharged',
      stateTitle: 'State projection (last payment)', idempotent: 'idempotent by nature',
      noMore: '— no new events left; try resending one —', nothingYet: '— nothing delivered yet —',
      applied: 'applied', duplicate: 'duplicate ignored',
      tupleHint: 'Edit two events and see how they compare. Try the presets.',
      presets: { mateixa: 'Same date', empat: 'Full tie', rellotge: 'Skewed clock' },
      keyLabel: 'Ordering key: ', keyTuple: '(date, seq, id)', keyVersion: '(seq, id) — aggregate version',
      eventWord: 'Event ', fields: { at: 'date', seq: 'seq', id: 'id' },
      stepsTitle: 'Field-by-field comparison',
      tie: 'tie, moving on to the next field', wins: function (x) { return 'event ' + x + ' wins'; },
      identical: '⚠️ Both events are identical on the key: there is no winner, it is the same event resent.',
      arrAB: 'A→B arrival: winner ', arrBA: ' · B→A arrival: winner ', converges: 'converges', diverges: 'diverges',
      uuidWarn: '⚠️ The UUID decided this. It is deterministic but arbitrary: every node picks the same winner, with no guarantee it is the one the business expected.',
      clockWarn: '⚠️ Clock and version disagree: the event with the higher date wins despite having the lower version. Try the “aggregate version” key.'
    }
  };
  var L = TEXT[(document.documentElement.lang || 'en').slice(0, 2)] || TEXT.en;

  var TEXT_V = {
    ca: {
      evt: { Created: 'Creada', ItemAdded: 'Línia afegida', Paid: 'Pagada', Cancelled: 'Cancel·lada' },
      appendHint: 'Dos empleats obren la mateixa comanda quan és a la versió 2. A la vol marcar com a pagada; B, cancel·lar-la. Tots dos envien la seva comanda.',
      chkVersion: 'Comprovar expected_version', streamTitle: 'Stream de la comanda',
      sendA: '📨 A: paga', sendB: '📨 B: cancel·la', rereadA: '↻ A rellegeix', rereadB: '↻ B rellegeix',
      sees: function (c, v) { return c + ' veu v' + v; },
      logOk: function (c, t, v) { return c + ': ' + t + ' → acceptat com a v' + v; },
      logConflict: function (c, t, e, a) { return c + ': ' + t + ' → ❌ conflicte: esperava v' + e + ', el stream ja és a v' + a; },
      broken: 'pagada i cancel·lada alhora', consistent: 'estat coherent',
      retryHint: 'El client envia «Paga» amb expected_version 2. El servidor l\'aplica, però la resposta es perd per la xarxa i el client reintenta la mateixa comanda.',
      chkIdem: "Guardar el command_id a l'event", send: '📨 Envia «Paga»', retry: '🔁 El client reintenta',
      lost: 'resposta perduda (timeout)', clientSees: 'El client veu: ',
      respOk: function (v) { return '✅ acceptat, v' + v; },
      respAlready: function (v) { return '✅ ja aplicada abans, v' + v; },
      respConflict: function (e, a) { return "❌ conflicte (esperava v" + e + ", és a v" + a + "): no sap si la seva comanda s'ha aplicat"; },
      srvApplied: function (v) { return 'servidor: afegit v' + v; }, srvAlready: function (v) { return 'servidor: ja el tenia (v' + v + '), no fa res'; },
      srvConflict: 'servidor: conflicte de versió, no afegeix res',
      charged: function (n) { return 'Pagaments cobrats: ' + n; }, once: 'cobrat un sol cop', many: function (n) { return 'cobrat ' + n + ' cops'; },
      gapHint: "Cinc events d'un mateix agregat, cadascun amb la seva versió, sumen 100 €. Reordena'ls, afegeix un duplicat o fes que se'n perdi un, i mira què fa cada projector.",
      chkDup: 'Afegeix un duplicat de v2', chkLoss: 'Perd v3 pel camí',
      fate: { applied: 'aplicat', appliedBuffer: "aplicat des de l'aparcament", duplicate: 'duplicat ignorat (correcte)', discardedDup: 'descartat: era un duplicat (inofensiu)', discardedLate: 'descartat: arriba tard, import perdut', double: 'sumat dues vegades', parked: function (n) { return 'aparcat, espera v' + n; } },
      traceTitle: 'Què ha fet amb cada event',
      strat: { sum: 'Suma-ho tot', discard: 'Descarta si v ≤ última', strict: 'Estricte: v = última + 1' },
      total: function (t, e) { return 'Total: ' + L.money(t) + ' (esperat ' + L.money(e) + ')'; },
      waiting: function (n) { return '⏳ falta v' + n + ': ho sap i espera'; }, wrong: 'incorrecte, i ningú no se n\'adona'
    },
    es: {
      evt: { Created: 'Creado', ItemAdded: 'Línea añadida', Paid: 'Pagado', Cancelled: 'Cancelado' },
      appendHint: 'Dos empleados abren el mismo pedido cuando está en la versión 2. A quiere marcarlo como pagado; B, cancelarlo. Los dos envían su comando.',
      chkVersion: 'Comprobar expected_version', streamTitle: 'Stream del pedido',
      sendA: '📨 A: paga', sendB: '📨 B: cancela', rereadA: '↻ A relee', rereadB: '↻ B relee',
      sees: function (c, v) { return c + ' ve v' + v; },
      logOk: function (c, t, v) { return c + ': ' + t + ' → aceptado como v' + v; },
      logConflict: function (c, t, e, a) { return c + ': ' + t + ' → ❌ conflicto: esperaba v' + e + ', el stream ya está en v' + a; },
      broken: 'pagado y cancelado a la vez', consistent: 'estado coherente',
      retryHint: 'El cliente envía «Paga» con expected_version 2. El servidor lo aplica, pero la respuesta se pierde por la red y el cliente reintenta el mismo comando.',
      chkIdem: 'Guardar el command_id en el evento', send: '📨 Envía «Paga»', retry: '🔁 El cliente reintenta',
      lost: 'respuesta perdida (timeout)', clientSees: 'El cliente ve: ',
      respOk: function (v) { return '✅ aceptado, v' + v; },
      respAlready: function (v) { return '✅ ya aplicado antes, v' + v; },
      respConflict: function (e, a) { return '❌ conflicto (esperaba v' + e + ', está en v' + a + '): no sabe si su comando se ha aplicado'; },
      srvApplied: function (v) { return 'servidor: añadido v' + v; }, srvAlready: function (v) { return 'servidor: ya lo tenía (v' + v + '), no hace nada'; },
      srvConflict: 'servidor: conflicto de versión, no añade nada',
      charged: function (n) { return 'Pagos cobrados: ' + n; }, once: 'cobrado una sola vez', many: function (n) { return 'cobrado ' + n + ' veces'; },
      gapHint: 'Cinco eventos de un mismo agregado, cada uno con su versión, suman 100 €. Reordénalos, añade un duplicado o haz que se pierda uno, y mira qué hace cada proyector.',
      chkDup: 'Añade un duplicado de v2', chkLoss: 'Se pierde v3 por el camino',
      fate: { applied: 'aplicado', appliedBuffer: 'aplicado desde el aparcamiento', duplicate: 'duplicado ignorado (correcto)', discardedDup: 'descartado: era un duplicado (inofensivo)', discardedLate: 'descartado: llega tarde, importe perdido', double: 'sumado dos veces', parked: function (n) { return 'aparcado, espera v' + n; } },
      traceTitle: 'Qué ha hecho con cada evento',
      strat: { sum: 'Súmalo todo', discard: 'Descarta si v ≤ última', strict: 'Estricto: v = última + 1' },
      total: function (t, e) { return 'Total: ' + L.money(t) + ' (esperado ' + L.money(e) + ')'; },
      waiting: function (n) { return '⏳ falta v' + n + ': lo sabe y espera'; }, wrong: 'incorrecto, y nadie se da cuenta'
    },
    en: {
      evt: { Created: 'Created', ItemAdded: 'Item added', Paid: 'Paid', Cancelled: 'Cancelled' },
      appendHint: 'Two employees open the same order while it is at version 2. A wants to mark it as paid; B wants to cancel it. Both send their command.',
      chkVersion: 'Check expected_version', streamTitle: 'Order stream',
      sendA: '📨 A: pay', sendB: '📨 B: cancel', rereadA: '↻ A rereads', rereadB: '↻ B rereads',
      sees: function (c, v) { return c + ' sees v' + v; },
      logOk: function (c, t, v) { return c + ': ' + t + ' → accepted as v' + v; },
      logConflict: function (c, t, e, a) { return c + ': ' + t + ' → ❌ conflict: expected v' + e + ', the stream is already at v' + a; },
      broken: 'paid and cancelled at once', consistent: 'consistent state',
      retryHint: 'The client sends “Pay” with expected_version 2. The server applies it, but the response is lost on the network and the client retries the same command.',
      chkIdem: 'Store the command_id on the event', send: '📨 Send “Pay”', retry: '🔁 Client retries',
      lost: 'response lost (timeout)', clientSees: 'The client sees: ',
      respOk: function (v) { return '✅ accepted, v' + v; },
      respAlready: function (v) { return '✅ already applied earlier, v' + v; },
      respConflict: function (e, a) { return '❌ conflict (expected v' + e + ', it is at v' + a + '): it cannot tell whether its command was applied'; },
      srvApplied: function (v) { return 'server: appended v' + v; }, srvAlready: function (v) { return 'server: already had it (v' + v + '), does nothing'; },
      srvConflict: 'server: version conflict, appends nothing',
      charged: function (n) { return 'Payments charged: ' + n; }, once: 'charged exactly once', many: function (n) { return 'charged ' + n + ' times'; },
      gapHint: 'Five events of the same aggregate, each with its version, add up to €100. Reorder them, add a duplicate or make one get lost, and see what each projector does.',
      chkDup: 'Add a duplicate of v2', chkLoss: 'Lose v3 on the way',
      fate: { applied: 'applied', appliedBuffer: 'applied from the parking area', duplicate: 'duplicate ignored (correct)', discardedDup: 'discarded: it was a duplicate (harmless)', discardedLate: 'discarded: arrived late, amount lost', double: 'added twice', parked: function (n) { return 'parked, waiting for v' + n; } },
      traceTitle: 'What it did with each event',
      strat: { sum: 'Add everything', discard: 'Drop if v ≤ last', strict: 'Strict: v = last + 1' },
      total: function (t, e) { return 'Total: ' + L.money(t) + ' (expected ' + L.money(e) + ')'; },
      waiting: function (n) { return '⏳ v' + n + ' is missing: it knows and waits'; }, wrong: 'wrong, and nobody notices'
    }
  };
  var V = TEXT_V[(document.documentElement.lang || 'en').slice(0, 2)] || TEXT_V.en;

  var TEXT_S = {
    ca: {
      schemaHint: "Un mateix event, OrderPlaced, ha tingut tres formes al llarg del temps. El projector només entén la v3. Activa els upcasters i mira què passa amb cada event del stream.",
      u12: 'Upcaster v1 → v2 (parteix el nom)', u23: 'Upcaster v2 → v3 (euros → cèntims)',
      shape: function (sv) { return 'esquema v' + sv; },
      cantRead: function (sv) { return "❌ no entén l'esquema v" + sv; },
      readAs: function (d) { return '✅ ' + d.first_name + ' ' + d.last_name + ' · ' + L.money(d.total_cents / 100); },
      revenue: function (t, e) { return 'Ingressos: ' + L.money(t / 100) + ' (esperat ' + L.money(e / 100) + ')'; },
      pureHint: "Els events vells no tenen placed_at, i l'upcaster l'ha d'omplir. Tria com, fes dos replays i compara'ls.",
      pureStrat: { now: "Hora actual (now())", recorded: "recorded_at de l'event", nul: 'null' },
      replay: '▶ Fes un replay', replayN: function (n) { return 'Replay #' + n; },
      same: 'idèntic al replay anterior', differs: 'diferent del replay anterior', first: 'primer replay',
      stratHint: "Tria quin tipus de canvi vols fer a l'esquema i mira quines estratègies hi encaixen.",
      changes: { add: 'Afegir un camp opcional', rename: "Canviar el nom d'un camp", split: 'Dividir un camp en dos', meaning: "Canviar el significat d'un camp" },
      strats: { tolerant: 'Lector tolerant', upcast: 'Upcasting en llegir', newtype: "Tipus d'event nou" },
      verdict: { ok: 'encaixa', warn: 'amb matisos', ko: 'no serveix' },
      reasons: {
        add:     { tolerant: "els lectors vells l'ignoren", upcast: 'omple un valor per defecte', newtype: 'excessiu per a això' },
        rename:  { tolerant: 'el lector ha de conèixer els dos noms', upcast: 'una línia de traducció', newtype: 'possible, però fa soroll' },
        split:   { tolerant: 'el lector no sap partir-lo', upcast: 'funciona, però endevina (noms compostos)', newtype: 'més net, més codi' },
        meaning: { tolerant: 'ho llegeix bé però ho interpreta malament', upcast: 'no pots inferir què volia dir', newtype: 'el passat conserva el seu significat' }
      }
    },
    es: {
      schemaHint: 'Un mismo evento, OrderPlaced, ha tenido tres formas a lo largo del tiempo. El proyector solo entiende la v3. Activa los upcasters y mira qué pasa con cada evento del stream.',
      u12: 'Upcaster v1 → v2 (parte el nombre)', u23: 'Upcaster v2 → v3 (euros → céntimos)',
      shape: function (sv) { return 'esquema v' + sv; },
      cantRead: function (sv) { return '❌ no entiende el esquema v' + sv; },
      readAs: function (d) { return '✅ ' + d.first_name + ' ' + d.last_name + ' · ' + L.money(d.total_cents / 100); },
      revenue: function (t, e) { return 'Ingresos: ' + L.money(t / 100) + ' (esperado ' + L.money(e / 100) + ')'; },
      pureHint: 'Los eventos viejos no tienen placed_at, y el upcaster tiene que rellenarlo. Elige cómo, haz dos replays y compáralos.',
      pureStrat: { now: 'Hora actual (now())', recorded: 'recorded_at del evento', nul: 'null' },
      replay: '▶ Haz un replay', replayN: function (n) { return 'Replay #' + n; },
      same: 'idéntico al replay anterior', differs: 'distinto del replay anterior', first: 'primer replay',
      stratHint: 'Elige qué tipo de cambio quieres hacer en el esquema y mira qué estrategias encajan.',
      changes: { add: 'Añadir un campo opcional', rename: 'Cambiar el nombre de un campo', split: 'Dividir un campo en dos', meaning: 'Cambiar el significado de un campo' },
      strats: { tolerant: 'Lector tolerante', upcast: 'Upcasting al leer', newtype: 'Tipo de evento nuevo' },
      verdict: { ok: 'encaja', warn: 'con matices', ko: 'no sirve' },
      reasons: {
        add:     { tolerant: 'los lectores viejos lo ignoran', upcast: 'rellena un valor por defecto', newtype: 'excesivo para esto' },
        rename:  { tolerant: 'el lector debe conocer los dos nombres', upcast: 'una línea de traducción', newtype: 'posible, pero hace ruido' },
        split:   { tolerant: 'el lector no sabe partirlo', upcast: 'funciona, pero adivina (nombres compuestos)', newtype: 'más limpio, más código' },
        meaning: { tolerant: 'lo lee bien pero lo interpreta mal', upcast: 'no puedes inferir qué quería decir', newtype: 'el pasado conserva su significado' }
      }
    },
    en: {
      schemaHint: 'One event, OrderPlaced, has had three shapes over time. The projector only understands v3. Switch the upcasters on and see what happens to each event in the stream.',
      u12: 'Upcaster v1 → v2 (splits the name)', u23: 'Upcaster v2 → v3 (euros → cents)',
      shape: function (sv) { return 'schema v' + sv; },
      cantRead: function (sv) { return '❌ does not understand schema v' + sv; },
      readAs: function (d) { return '✅ ' + d.first_name + ' ' + d.last_name + ' · ' + L.money(d.total_cents / 100); },
      revenue: function (t, e) { return 'Revenue: ' + L.money(t / 100) + ' (expected ' + L.money(e / 100) + ')'; },
      pureHint: 'The old events have no placed_at, and the upcaster has to fill it in. Choose how, run two replays and compare them.',
      pureStrat: { now: 'Current time (now())', recorded: "the event's recorded_at", nul: 'null' },
      replay: '▶ Run a replay', replayN: function (n) { return 'Replay #' + n; },
      same: 'identical to the previous replay', differs: 'different from the previous replay', first: 'first replay',
      stratHint: 'Pick the kind of change you want to make to the schema and see which strategies fit.',
      changes: { add: 'Add an optional field', rename: 'Rename a field', split: 'Split a field in two', meaning: 'Change what a field means' },
      strats: { tolerant: 'Tolerant reader', upcast: 'Upcasting on read', newtype: 'New event type' },
      verdict: { ok: 'fits', warn: 'with caveats', ko: 'does not work' },
      reasons: {
        add:     { tolerant: 'old readers ignore it', upcast: 'fills in a default value', newtype: 'overkill for this' },
        rename:  { tolerant: 'the reader must know both names', upcast: 'one line of translation', newtype: 'possible, but noisy' },
        split:   { tolerant: "the reader can't split it", upcast: 'works, but it guesses (compound names)', newtype: 'cleaner, more code' },
        meaning: { tolerant: 'reads fine but interprets wrongly', upcast: "you can't infer what it meant", newtype: 'the past keeps its meaning' }
      }
    }
  };
  var S = TEXT_S[(document.documentElement.lang || 'en').slice(0, 2)] || TEXT_S.en;

  /* ================= UI ================= */

  function h(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') { n.className = props[k]; }
      else if (k.indexOf('on') === 0) { n.addEventListener(k.slice(2), props[k]); }
      else { n.setAttribute(k, props[k]); }
    });
    [].concat(kids == null ? [] : kids).forEach(function (c) {
      if (c == null) { return; }
      n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    });
    return n;
  }
  function clear(n) { while (n.firstChild) { n.removeChild(n.firstChild); } return n; }
  function btn(label, onclick, extra) {
    return h('button', { type: 'button', class: 'lab-btn' + (extra ? ' ' + extra : ''), onclick: onclick }, label);
  }
  function badge(ok, text) { return h('span', { class: 'lab-badge ' + (ok ? 'ok' : 'ko') }, (ok ? '✅ ' : '❌ ') + text); }
  function rnd(n) { return Math.floor(Math.random() * n); }
  function hex4() { var s = ''; for (var i = 0; i < 4; i++) { s += '0123456789abcdef'[rnd(16)]; } return s; }
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = rnd(i + 1), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }

  /* ---------- Lab 1: reorder ---------- */
  var ORDER_EVENTS = [
    { id: '7be2', key: 'created', at: '10:00:00', seq: 1 },
    { id: 'c41a', key: 'paid',    at: '10:00:05', seq: 2 },
    { id: '19d0', key: 'shipped', at: '10:00:05', seq: 3 }
  ];
  var CORRECT = 'shipped';

  function labReorder(box) {
    var order = [0, 1, 2];
    var list = h('ol', { class: 'lab-events' });
    var results = h('div', { class: 'lab-results' });
    var tests = h('div', { class: 'lab-tests' });
    var keys = Object.keys(STRATEGIES);

    function move(pos, d) {
      var j = pos + d;
      if (j < 0 || j >= order.length) { return; }
      var t = order[pos]; order[pos] = order[j]; order[j] = t;
      clear(tests); render();
    }
    function render() {
      clear(list);
      order.forEach(function (idx, pos) {
        var e = ORDER_EVENTS[idx];
        list.appendChild(h('li', { class: 'lab-ev' }, [
          h('span', { class: 'lab-pos' }, pos + 1),
          h('span', { class: 'lab-ev-main' }, [h('strong', {}, L.ev[e.key]),
            h('code', {}, e.at + ' · seq ' + e.seq + ' · #' + e.id)]),
          btn('▲', function () { move(pos, -1); }, 'sm'),
          btn('▼', function () { move(pos, 1); }, 'sm')
        ]));
      });
      clear(results);
      var seq = order.map(function (i) { return ORDER_EVENTS[i]; });
      keys.forEach(function (k) {
        var r = project(k, seq), good = r.state.key === CORRECT;
        results.appendChild(h('div', { class: 'lab-card' }, [
          h('h4', {}, L.strategy[k]),
          h('p', { class: 'lab-state' }, [L.finalState, h('strong', {}, L.status[r.state.key])]),
          badge(good, good ? L.correct : L.shouldBe(L.status[CORRECT])),
          h('pre', { class: 'lab-sql' }, STRATEGIES[k].sql)
        ]));
      });
    }
    function runAll() {
      var perms = permutations([0, 1, 2]);
      var hits = {}; keys.forEach(function (k) { hits[k] = 0; });
      var tbody = h('tbody');
      perms.forEach(function (p) {
        var seq = p.map(function (i) { return ORDER_EVENTS[i]; });
        var tr = h('tr', {}, [h('td', {}, p.map(function (i) { return L.short[ORDER_EVENTS[i].key]; }).join(' → '))]);
        keys.forEach(function (k) {
          var st = project(k, seq).state.key, ok = st === CORRECT;
          if (ok) { hits[k]++; }
          tr.appendChild(h('td', { class: ok ? 'ok' : 'ko' }, (ok ? '✅ ' : '❌ ') + L.status[st]));
        });
        tbody.appendChild(tr);
      });
      var head = h('tr', {}, [h('th', {}, L.arrivalOrder)].concat(keys.map(function (k) { return h('th', {}, L.strategy[k]); })));
      var foot = h('tr', { class: 'lab-total' }, [h('td', {}, L.hits)].concat(keys.map(function (k) { return h('td', {}, hits[k] + ' / ' + perms.length); })));
      clear(tests).appendChild(h('div', { class: 'lab-table-wrap' }, h('table', { class: 'lab-table' }, [h('thead', {}, head), tbody, h('tfoot', {}, foot)])));
    }

    box.appendChild(h('p', { class: 'lab-hint' }, L.reorderHint));
    box.appendChild(list);
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn(L.shuffle, function () { order = shuffle(order); clear(tests); render(); }),
      btn(L.original, function () { order = [0, 1, 2]; clear(tests); render(); }),
      btn(L.testAll, runAll, 'primary')
    ]));
    box.appendChild(results);
    box.appendChild(tests);
    render();
  }

  /* ---------- Lab 2: dedupe ---------- */
  var PAYMENTS = [
    { id: 'a1f3', amount: 50, at: '10:00:01', seq: 1 },
    { id: 'b27c', amount: 25, at: '10:00:02', seq: 2 },
    { id: 'c9e0', amount: 10, at: '10:00:03', seq: 3 }
  ];
  function payLabel(e) { return L.payLabel + L.money(e.amount); }

  function labDedupe(box) {
    var dedupe = false, next, delivered, model, last, log;
    var info = h('div', { class: 'lab-results' });
    var logEl = h('ul', { class: 'lab-log' });
    var check = h('input', { type: 'checkbox', id: 'dedupe-' + Math.random().toString(36).slice(2) });

    function reset() {
      next = 0; delivered = []; model = { total: 0, seen: {} }; last = null; log = [];
      render();
    }
    function deliver(e, tag) {
      var res = applyCounter(model, e, dedupe);
      if (!last || compareKey(last, e) < 0) { last = e; } /* projecció d'estat: guarda de tupla */
      if (delivered.indexOf(e) < 0) { delivered.push(e); }
      log.unshift(tag + ' ' + payLabel(e) + ' (#' + e.id + ') → ' + L[res]);
      render();
    }
    function deliverNext() {
      if (next >= PAYMENTS.length) { log.unshift(L.noMore); return render(); }
      deliver(PAYMENTS[next++], '📨');
    }
    function redeliver() {
      if (!delivered.length) { log.unshift(L.nothingYet); return render(); }
      deliver(delivered[rnd(delivered.length)], '🔁');
    }
    function chaos() {
      reset();
      var pile = [];
      PAYMENTS.forEach(function (p) { for (var i = 0, n = 1 + rnd(3); i < n; i++) { pile.push(p); } });
      shuffle(pile).forEach(function (p) { deliver(p, '🌪️'); });
      next = PAYMENTS.length;
    }
    function render() {
      var expected = delivered.reduce(function (s, e) { return s + e.amount; }, 0);
      var good = model.total === expected;
      clear(info);
      info.appendChild(h('div', { class: 'lab-card' }, [
        h('h4', {}, L.counterTitle),
        h('p', { class: 'lab-state' }, [h('strong', {}, L.money(model.total)), ' · ' + L.expected + ' ' + L.money(expected)]),
        badge(good, good ? L.correct : L.overcharged)
      ]));
      info.appendChild(h('div', { class: 'lab-card' }, [
        h('h4', {}, L.stateTitle),
        h('p', { class: 'lab-state' }, [h('strong', {}, last ? payLabel(last) : '—')]),
        badge(true, L.idempotent)
      ]));
      clear(logEl);
      log.slice(0, 8).forEach(function (l) { logEl.appendChild(h('li', {}, l)); });
    }

    check.addEventListener('change', function () { dedupe = check.checked; });
    box.appendChild(h('p', { class: 'lab-hint' }, L.dedupeHint));
    box.appendChild(h('label', { class: 'lab-check', for: check.id }, [check, ' ' + L.dedupeBy + ' ', h('code', {}, 'event_id'), ' (', h('code', {}, 'processed_events'), ')']));
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn(L.next, deliverNext, 'primary'),
      btn(L.dup, redeliver),
      btn(L.chaos, chaos),
      btn(L.reset, reset)
    ]));
    box.appendChild(info);
    box.appendChild(logEl);
    reset();
  }

  /* ---------- Lab 3: tuple ---------- */
  var PRESETS = {
    mateixa:  { a: { at: '10:00:05', seq: 2, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } },
    empat:    { a: { at: '10:00:05', seq: 3, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } },
    rellotge: { a: { at: '10:00:07', seq: 2, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } }
  };

  function labTuple(box) {
    var mode = 'tuple'; /* 'tuple' | 'version' */
    var A = Object.assign({ label: 'A' }, PRESETS.mateixa.a);
    var B = Object.assign({ label: 'B' }, PRESETS.mateixa.b);
    var form = h('div', { class: 'lab-pair' });
    var out = h('div', { class: 'lab-card wide' });

    function field(ev, key, type, opts) {
      var input;
      if (opts) {
        input = h('select', {}, opts.map(function (o) { return h('option', { value: o }, o); }));
      } else {
        input = h('input', { type: type, value: ev[key] });
      }
      input.value = ev[key];
      input.addEventListener('input', function () {
        var v = input.value;
        if (key === 'seq') { v = Math.max(0, parseInt(v, 10) || 0); }
        if (key === 'id') { v = v.toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 4); }
        ev[key] = v; render();
      });
      return h('label', {}, [h('span', {}, L.fields[key]), input]);
    }
    function eventForm(ev) {
      return h('div', { class: 'lab-card' }, [
        h('h4', {}, L.eventWord + ev.label),
        field(ev, 'at', 'text', ['10:00:04', '10:00:05', '10:00:06', '10:00:07']),
        field(ev, 'seq', 'number'),
        field(ev, 'id', 'text'),
        btn('🎲 id', function () { ev.id = hex4(); build(); }, 'sm')
      ]);
    }
    function load(p) { Object.assign(A, p.a); Object.assign(B, p.b); build(); }
    function build() { clear(form); form.appendChild(eventForm(A)); form.appendChild(eventForm(B)); render(); }

    function steps() {
      var fields = mode === 'tuple' ? ['at', 'seq', 'id'] : ['seq', 'id'];
      var rows = [], winner = null, decidedBy = null;
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i], c = cmp(A[f], B[f]), name = L.fields[f];
        if (c === 0) { rows.push(name + ': ' + A[f] + ' = ' + B[f] + ' → ' + L.tie); continue; }
        winner = c > 0 ? A : B; decidedBy = f;
        rows.push(name + ': ' + A[f] + (c > 0 ? ' > ' : ' < ') + B[f] + ' → ' + L.wins(winner.label));
        break;
      }
      return { rows: rows, winner: winner, decidedBy: decidedBy };
    }
    function render() {
      var cmpFn = mode === 'tuple' ? compareKey : compareVersion;
      var s = steps();
      clear(out);
      out.appendChild(h('h4', {}, L.stepsTitle));
      out.appendChild(h('ol', { class: 'lab-steps' }, s.rows.map(function (r) { return h('li', {}, r); })));
      if (!s.winner) {
        out.appendChild(h('p', { class: 'lab-warn' }, L.identical));
        return;
      }
      /* convergència: provem els dos ordres d'arribada */
      var fwd = [A, B].reduce(function (st, e) { return !st || cmpFn(st, e) < 0 ? e : st; }, null);
      var bwd = [B, A].reduce(function (st, e) { return !st || cmpFn(st, e) < 0 ? e : st; }, null);
      out.appendChild(h('p', {}, [
        L.arrAB, h('strong', {}, fwd.label), L.arrBA, h('strong', {}, bwd.label), ' ',
        badge(fwd === bwd, fwd === bwd ? L.converges : L.diverges)
      ]));
      if (s.decidedBy === 'id') { out.appendChild(h('p', { class: 'lab-warn' }, L.uuidWarn)); }
      if (mode === 'tuple' && s.decidedBy === 'at' && A.seq !== B.seq && (A.at > B.at) !== (A.seq > B.seq)) {
        out.appendChild(h('p', { class: 'lab-warn' }, L.clockWarn));
      }
    }

    box.appendChild(h('p', { class: 'lab-hint' }, L.tupleHint));
    box.appendChild(h('div', { class: 'lab-actions' }, Object.keys(PRESETS).map(function (k) {
      return btn(L.presets[k], function () { load(PRESETS[k]); });
    })));
    var sel = h('select', { 'aria-label': L.keyLabel }, [
      h('option', { value: 'tuple' }, L.keyTuple),
      h('option', { value: 'version' }, L.keyVersion)
    ]);
    sel.addEventListener('change', function () { mode = sel.value; render(); });
    box.appendChild(h('label', { class: 'lab-check' }, [L.keyLabel, sel]));
    box.appendChild(form);
    box.appendChild(out);
    build();
  }


  /* ---------- Lab 4: append (concurrència optimista) ---------- */
  function baseStream() { return [{ v: 1, type: 'Created' }, { v: 2, type: 'ItemAdded' }]; }
  function streamView(stream) {
    return h('div', { class: 'lab-stream' }, stream.map(function (e) {
      return h('span', { class: 'lab-chip' }, 'v' + e.v + ' ' + V.evt[e.type]);
    }));
  }

  function labAppend(box) {
    var stream, seen, check = false, log;
    var info = h('div', { class: 'lab-results' });
    var logEl = h('ul', { class: 'lab-log' });
    var chk = h('input', { type: 'checkbox', id: 'chk-' + Math.random().toString(36).slice(2) });
    var CMD = { A: 'Paid', B: 'Cancelled' };

    function reset() { stream = baseStream(); seen = { A: 2, B: 2 }; log = []; render(); }
    function send(c) {
      var stale = seen[c] !== stream.length;
      var r = appendEvent(stream, { type: CMD[c] }, seen[c], check);
      if (r.ok && stale) { stream[stream.length - 1].stale = true; }
      log.unshift(r.ok ? V.logOk(c, V.evt[CMD[c]], r.version) : V.logConflict(c, V.evt[CMD[c]], seen[c], r.actual));
      render();
    }
    function reread(c) { seen[c] = stream.length; render(); }
    function render() {
      var bad = stream.some(function (e) { return e.stale; });
      clear(info);
      info.appendChild(h('div', { class: 'lab-card wide' }, [
        h('h4', {}, V.streamTitle), streamView(stream),
        h('p', { class: 'lab-state' }, [V.sees('A', seen.A) + ' · ' + V.sees('B', seen.B)]),
        badge(!bad, bad ? V.broken : V.consistent)
      ]));
      clear(logEl);
      log.slice(0, 6).forEach(function (l) { logEl.appendChild(h('li', {}, l)); });
    }
    chk.addEventListener('change', function () { check = chk.checked; });
    box.appendChild(h('p', { class: 'lab-hint' }, V.appendHint));
    box.appendChild(h('label', { class: 'lab-check', for: chk.id }, [chk, ' ', h('code', {}, V.chkVersion)]));
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn(V.sendA, function () { send('A'); }, 'primary'), btn(V.sendB, function () { send('B'); }, 'primary'),
      btn(V.rereadA, function () { reread('A'); }), btn(V.rereadB, function () { reread('B'); }), btn(L.reset, reset)
    ]));
    box.appendChild(info);
    box.appendChild(logEl);
    reset();
  }

  /* ---------- Lab 5: retry (comandes idempotents) ---------- */
  function labRetry(box) {
    var stream, opts = { check: false, idem: false }, view, log;
    var info = h('div', { class: 'lab-results' });
    var logEl = h('ul', { class: 'lab-log' });
    var id = Math.random().toString(36).slice(2);
    var cmd = { id: 'c91', type: 'Paid', expected: 2 };

    function reset() { stream = baseStream(); view = '—'; log = []; render(); }
    function run(lost) {
      var r = handleCommand(stream, cmd, opts);
      log.unshift(r.ok ? (r.already ? V.srvAlready(r.version) : V.srvApplied(r.version)) : V.srvConflict);
      view = lost ? V.lost : (r.ok ? (r.already ? V.respAlready(r.version) : V.respOk(r.version)) : V.respConflict(cmd.expected, r.actual));
      render();
    }
    function render() {
      var n = stream.filter(function (e) { return e.type === 'Paid'; }).length;
      clear(info);
      info.appendChild(h('div', { class: 'lab-card wide' }, [
        h('h4', {}, V.streamTitle), streamView(stream),
        h('p', { class: 'lab-state' }, [V.clientSees, h('strong', {}, view)]),
        h('p', { class: 'lab-state' }, V.charged(n)),
        badge(n <= 1, n <= 1 ? V.once : V.many(n))
      ]));
      clear(logEl);
      log.slice(0, 6).forEach(function (l) { logEl.appendChild(h('li', {}, l)); });
    }
    function check(key, label) {
      var c = h('input', { type: 'checkbox', id: key + id });
      c.addEventListener('change', function () { opts[key] = c.checked; });
      return h('label', { class: 'lab-check', for: key + id }, [c, ' ', h('code', {}, label)]);
    }
    box.appendChild(h('p', { class: 'lab-hint' }, V.retryHint));
    box.appendChild(h('div', { class: 'lab-checks' }, [check('check', V.chkVersion), check('idem', V.chkIdem)]));
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn(V.send, function () { run(true); }, 'primary'), btn(V.retry, function () { run(false); }), btn(L.reset, reset)
    ]));
    box.appendChild(info);
    box.appendChild(logEl);
    reset();
  }

  /* ---------- Lab 6: gap (projector amb versions) ---------- */
  function labGap(box) {
    var order = [0, 1, 2, 3, 4, 5], dup = false, loss = false;
    var list = h('ol', { class: 'lab-events' });
    var results = h('div', { class: 'lab-results' });
    var keys = ['sum', 'discard', 'strict'];
    var cd = h('input', { type: 'checkbox' }), cl = h('input', { type: 'checkbox' });

    function visible() {
      return order.filter(function (i) { return !(loss && VERSIONED[i].v === 3) && (dup || i !== 5); });
    }
    function move(pos, d) {
      var vis = visible(), j = pos + d;
      if (j < 0 || j >= vis.length) { return; }
      var a = order.indexOf(vis[pos]), b = order.indexOf(vis[j]), t = order[a]; order[a] = order[b]; order[b] = t;
      render();
    }
    function render() {
      var vis = visible();
      clear(list);
      vis.forEach(function (idx, pos) {
        var e = VERSIONED[idx];
        list.appendChild(h('li', { class: 'lab-ev' }, [
          h('span', { class: 'lab-pos' }, pos + 1),
          h('span', { class: 'lab-ev-main' }, [h('strong', {}, 'v' + e.v + (e.dup ? ' (dup)' : '')), h('code', {}, '+' + L.money(e.amount))]),
          btn('▲', function () { move(pos, -1); }, 'sm'), btn('▼', function () { move(pos, 1); }, 'sm')
        ]));
      });
      var arrivals = vis.map(function (i) { return VERSIONED[i]; });
      clear(results);
      keys.forEach(function (k) {
        var r = runVersioned(k, arrivals), good = r.total === VERSIONED_TOTAL;
        results.appendChild(h('div', { class: 'lab-card' }, [
          h('h4', {}, V.strat[k]),
          h('p', { class: 'lab-state' }, V.total(r.total, VERSIONED_TOTAL)),
          r.waiting ? h('span', { class: 'lab-badge wait' }, V.waiting(r.waiting)) : badge(good, good ? L.correct : V.wrong),
          h('p', { class: 'lab-trace-title' }, V.traceTitle),
          h('ul', { class: 'lab-trace' }, r.trace.map(function (t) {
            var q = t.fate === 'parked' ? 'wait' : (t.fate === 'double' || t.fate === 'discardedLate') ? 'ko' : 'ok';
            var label = t.fate === 'parked' ? V.fate.parked(t.waitFor) : V.fate[t.fate];
            return h('li', { class: 'fate-' + q }, 'v' + t.v + ' · ' + label);
          }))
        ]));
      });
    }
    cd.addEventListener('change', function () { dup = cd.checked; render(); });
    cl.addEventListener('change', function () { loss = cl.checked; render(); });
    box.appendChild(h('p', { class: 'lab-hint' }, V.gapHint));
    box.appendChild(list);
    box.appendChild(h('div', { class: 'lab-checks' }, [
      h('label', { class: 'lab-check' }, [cd, ' ' + V.chkDup]), h('label', { class: 'lab-check' }, [cl, ' ' + V.chkLoss])
    ]));
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn(L.shuffle, function () { order = shuffle(order); render(); }),
      btn(L.original, function () { order = [0, 1, 2, 3, 4, 5]; render(); })
    ]));
    box.appendChild(results);
    render();
  }

  /* ---------- Lab 7: schema (upcasting en cadena) ---------- */
  function labSchema(box) {
    var on = { u12: false, u23: false };
    var info = h('div', { class: 'lab-results' });
    function render() {
      var r = projectSchema(on), good = r.total === SCHEMA_TOTAL;
      clear(info);
      info.appendChild(h('div', { class: 'lab-card wide' }, [
        h('h4', {}, 'OrderPlaced'),
        h('ul', { class: 'lab-log schema-rows' }, r.rows.map(function (row) {
          return h('li', {}, 'v' + row.v + ' · ' + S.shape(row.from) + (row.to !== row.from ? ' → v' + row.to : '') + ' · ' +
            (row.ok ? S.readAs(row.data) : S.cantRead(row.to)));
        })),
        h('p', { class: 'lab-state' }, S.revenue(r.total, SCHEMA_TOTAL)),
        badge(good, good ? L.correct : V.wrong)
      ]));
    }
    function check(key, label) {
      var c = h('input', { type: 'checkbox' });
      c.addEventListener('change', function () { on[key] = c.checked; render(); });
      return h('label', { class: 'lab-check' }, [c, ' ' + label]);
    }
    box.appendChild(h('p', { class: 'lab-hint' }, S.schemaHint));
    box.appendChild(h('div', { class: 'lab-checks' }, [check('u12', S.u12), check('u23', S.u23)]));
    box.appendChild(info);
    render();
  }

  /* ---------- Lab 8: pure (upcasters deterministes) ---------- */
  function labPure(box) {
    var strat = 'now', n = 0, history = [];
    var info = h('div', { class: 'lab-results' });
    var sel = h('select', { 'aria-label': 'placed_at' }, Object.keys(S.pureStrat).map(function (k) {
      return h('option', { value: k }, S.pureStrat[k]);
    }));
    function reset() { n = 0; history = []; render(); }
    function replay() {
      var vals = replayPlacedAt(strat === 'nul' ? 'null' : strat, n);
      history.push({ n: ++n, vals: vals, fp: JSON.stringify(vals) });
      render();
    }
    function render() {
      clear(info);
      history.slice(-5).forEach(function (r, i, arr) {
        var prev = r.n > 1 ? history[r.n - 2] : null;
        var line = r.vals.map(function (x) { return x === null ? '—' : x; }).join('  ·  ');
        info.appendChild(h('div', { class: 'lab-card wide' }, [
          h('h4', {}, S.replayN(r.n)),
          h('p', { class: 'lab-state' }, h('code', {}, 'placed_at: ' + line)),
          prev ? badge(prev.fp === r.fp, prev.fp === r.fp ? S.same : S.differs) : h('span', { class: 'lab-badge wait' }, S.first)
        ]));
      });
    }
    sel.addEventListener('change', function () { strat = sel.value; reset(); });
    box.appendChild(h('p', { class: 'lab-hint' }, S.pureHint));
    box.appendChild(h('label', { class: 'lab-check' }, [h('code', {}, 'placed_at = '), sel]));
    box.appendChild(h('div', { class: 'lab-actions' }, [btn(S.replay, replay, 'primary'), btn(L.reset, reset)]));
    box.appendChild(info);
    render();
  }

  /* ---------- Lab 9: strategy (quin tipus de canvi, quina estratègia) ---------- */
  function labStrategy(box) {
    var current = CHANGES[0];
    var info = h('div', { class: 'lab-results' });
    var btns = h('div', { class: 'lab-actions' });
    function render() {
      clear(btns);
      CHANGES.forEach(function (c) {
        btns.appendChild(btn(S.changes[c], function () { current = c; render(); }, c === current ? 'primary' : ''));
      });
      clear(info);
      ['tolerant', 'upcast', 'newtype'].forEach(function (k) {
        var v = VERDICT[current][k];
        info.appendChild(h('div', { class: 'lab-card' }, [
          h('h4', {}, S.strats[k]),
          v === 'warn' ? h('span', { class: 'lab-badge wait' }, '⚠️ ' + S.verdict[v]) : badge(v === 'ok', S.verdict[v]),
          h('p', { class: 'lab-state' }, S.reasons[current][k])
        ]));
      });
    }
    box.appendChild(h('p', { class: 'lab-hint' }, S.stratHint));
    box.appendChild(btns);
    box.appendChild(info);
    render();
  }

  var LABS = { reorder: labReorder, dedupe: labDedupe, tuple: labTuple, append: labAppend, retry: labRetry, gap: labGap, schema: labSchema, pure: labPure, strategy: labStrategy };
  function mount() {
    [].forEach.call(document.querySelectorAll('[data-lab]'), function (box) {
      var fn = LABS[box.getAttribute('data-lab')];
      if (fn && !box.hasChildNodes()) { box.setAttribute('data-title', L.lab); fn(box); }
    });
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', mount); } else { mount(); }
})(this);
