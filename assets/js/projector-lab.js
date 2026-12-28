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

  var api = {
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

  var LABS = { reorder: labReorder, dedupe: labDedupe, tuple: labTuple };
  function mount() {
    [].forEach.call(document.querySelectorAll('[data-lab]'), function (box) {
      var fn = LABS[box.getAttribute('data-lab')];
      if (fn && !box.hasChildNodes()) { box.setAttribute('data-title', L.lab); fn(box); }
    });
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', mount); } else { mount(); }
})(this);
