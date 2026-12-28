/* Laboratoris interactius de la sèrie "Projectors idempotents".
 * JavaScript pla, sense dependències. Cada laboratori es munta sobre un
 * <div data-lab="reorder|dedupe|tuple"></div>.
 * El model (estratègies, permutacions) és pur i es pot provar amb node. */
(function (root) {
  'use strict';

  /* ================= MODEL (sense DOM) ================= */

  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /* Clau d'ordre completa: (data, seq, id). Les hores són "HH:MM:SS" i els
   * ids hex en minúscula, així que la comparació de text és la correcta. */
  function compareKey(a, b) { return cmp(a.at, b.at) || cmp(a.seq, b.seq) || cmp(a.id, b.id); }
  /* Clau per versió d'agregat: (seq, id). La data no hi intervé. */
  function compareVersion(a, b) { return cmp(a.seq, b.seq) || cmp(a.id, b.id); }

  var STRATEGIES = {
    arrival: {
      name: "L'últim que arriba guanya",
      sql: 'DO UPDATE SET status = EXCLUDED.status\n-- sense cap guarda',
      wins: function () { return true; }
    },
    date: {
      name: 'Compara només la data',
      sql: 'WHERE last_occurred_at\n    < EXCLUDED.last_occurred_at',
      wins: function (s, e) { return !s || e.at > s.at; }
    },
    tuple: {
      name: 'Tupla (data, seq, id)',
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

  /* Projector de comptador: suma l'import; amb dedupe ignora event_ids repetits. */
  function applyCounter(model, e, dedupe) {
    if (dedupe && model.seen[e.id]) { return 'duplicat ignorat'; }
    model.seen[e.id] = true;
    model.total += e.amount;
    return 'aplicat';
  }

  var api = {
    STRATEGIES: STRATEGIES, project: project, permutations: permutations,
    compareKey: compareKey, compareVersion: compareVersion, applyCounter: applyCounter
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (typeof document === 'undefined') { return; }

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
    { id: '7be2', label: 'Comanda creada',  status: 'creada',  at: '10:00:00', seq: 1 },
    { id: 'c41a', label: 'Pagament rebut',  status: 'pagada',  at: '10:00:05', seq: 2 },
    { id: '19d0', label: 'Comanda enviada', status: 'enviada', at: '10:00:05', seq: 3 }
  ];
  var SHORT = ['Creada', 'Pagada', 'Enviada'];
  var CORRECT = 'enviada';

  function labReorder(box) {
    var order = [0, 1, 2];
    var list = h('ol', { class: 'lab-events' });
    var results = h('div', { class: 'lab-results' });
    var tests = h('div', { class: 'lab-tests' });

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
          h('span', { class: 'lab-ev-main' }, [h('strong', {}, e.label),
            h('code', {}, e.at + ' · seq ' + e.seq + ' · #' + e.id)]),
          btn('▲', function () { move(pos, -1); }, 'sm'),
          btn('▼', function () { move(pos, 1); }, 'sm')
        ]));
      });
      clear(results);
      var seq = order.map(function (i) { return ORDER_EVENTS[i]; });
      Object.keys(STRATEGIES).forEach(function (k) {
        var r = project(k, seq);
        results.appendChild(h('div', { class: 'lab-card' }, [
          h('h4', {}, STRATEGIES[k].name),
          h('p', { class: 'lab-state' }, ['Estat final: ', h('strong', {}, r.state.status)]),
          badge(r.state.status === CORRECT, r.state.status === CORRECT ? 'correcte' : 'hauria de ser «' + CORRECT + '»'),
          h('pre', { class: 'lab-sql' }, STRATEGIES[k].sql)
        ]));
      });
    }
    function runAll() {
      var perms = permutations([0, 1, 2]);
      var keys = Object.keys(STRATEGIES);
      var good = {}; keys.forEach(function (k) { good[k] = 0; });
      var tbody = h('tbody');
      perms.forEach(function (p) {
        var seq = p.map(function (i) { return ORDER_EVENTS[i]; });
        var tr = h('tr', {}, [h('td', {}, p.map(function (i) { return SHORT[i]; }).join(' → '))]);
        keys.forEach(function (k) {
          var st = project(k, seq).state.status, ok = st === CORRECT;
          if (ok) { good[k]++; }
          tr.appendChild(h('td', { class: ok ? 'ok' : 'ko' }, (ok ? '✅ ' : '❌ ') + st));
        });
        tbody.appendChild(tr);
      });
      var head = h('tr', {}, [h('th', {}, "Ordre d'arribada")].concat(keys.map(function (k) { return h('th', {}, STRATEGIES[k].name); })));
      var foot = h('tr', { class: 'lab-total' }, [h('td', {}, 'Encerts')].concat(keys.map(function (k) { return h('td', {}, good[k] + ' / ' + perms.length); })));
      clear(tests).appendChild(h('div', { class: 'lab-table-wrap' }, h('table', { class: 'lab-table' }, [h('thead', {}, head), tbody, h('tfoot', {}, foot)])));
    }

    box.appendChild(h('p', { class: 'lab-hint' }, "Reordena l'arribada dels events amb ▲ ▼ i mira què en fa cada projector."));
    box.appendChild(list);
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn('🎲 Barreja', function () { order = shuffle(order); clear(tests); render(); }),
      btn('↺ Ordre original', function () { order = [0, 1, 2]; clear(tests); render(); }),
      btn('🧪 Prova els 6 ordres', runAll, 'primary')
    ]));
    box.appendChild(results);
    box.appendChild(tests);
    render();
  }

  /* ---------- Lab 2: dedupe ---------- */
  var PAYMENTS = [
    { id: 'a1f3', label: 'Pagament de 50 €', amount: 50, at: '10:00:01', seq: 1 },
    { id: 'b27c', label: 'Pagament de 25 €', amount: 25, at: '10:00:02', seq: 2 },
    { id: 'c9e0', label: 'Pagament de 10 €', amount: 10, at: '10:00:03', seq: 3 }
  ];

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
      log.unshift(tag + ' ' + e.label + ' (#' + e.id + ') → ' + res);
      render();
    }
    function deliverNext() {
      if (next >= PAYMENTS.length) { log.unshift('— no queden events nous; prova de reenviar-ne algun —'); return render(); }
      deliver(PAYMENTS[next++], '📨');
    }
    function redeliver() {
      if (!delivered.length) { log.unshift('— encara no s\'ha lliurat res —'); return render(); }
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
      clear(info);
      info.appendChild(h('div', { class: 'lab-card' }, [
        h('h4', {}, 'Comptador (total += import)'),
        h('p', { class: 'lab-state' }, [h('strong', {}, model.total + ' €'), ' · esperat ' + expected + ' €']),
        badge(model.total === expected, model.total === expected ? 'correcte' : 'cobrat de més')
      ]));
      info.appendChild(h('div', { class: 'lab-card' }, [
        h('h4', {}, "Projecció d'estat (últim pagament)"),
        h('p', { class: 'lab-state' }, [h('strong', {}, last ? last.label : '—')]),
        badge(true, 'idempotent per naturalesa')
      ]));
      clear(logEl);
      log.slice(0, 8).forEach(function (l) { logEl.appendChild(h('li', {}, l)); });
    }

    check.addEventListener('change', function () { dedupe = check.checked; });
    box.appendChild(h('p', { class: 'lab-hint' }, 'El broker entrega «com a mínim un cop». Entrega events, reenvia duplicats i activa la defensa.'));
    box.appendChild(h('label', { class: 'lab-check', for: check.id }, [check, ' Deduplicar per ', h('code', {}, 'event_id'), ' (', h('code', {}, 'processed_events'), ')']));
    box.appendChild(h('div', { class: 'lab-actions' }, [
      btn('📨 Entrega el següent', deliverNext, 'primary'),
      btn('🔁 Reenvia un duplicat', redeliver),
      btn('🌪️ Caos', chaos),
      btn('↺ Reinicia', reset)
    ]));
    box.appendChild(info);
    box.appendChild(logEl);
    reset();
  }

  /* ---------- Lab 3: tuple ---------- */
  var PRESETS = {
    mateixa: { label: 'Mateixa data', a: { at: '10:00:05', seq: 2, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } },
    empat:   { label: 'Empat total', a: { at: '10:00:05', seq: 3, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } },
    rellotge:{ label: 'Rellotge desajustat', a: { at: '10:00:07', seq: 2, id: 'c41a' }, b: { at: '10:00:05', seq: 3, id: '19d0' } }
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
      return h('label', {}, [h('span', {}, key), input]);
    }
    function eventForm(ev) {
      return h('div', { class: 'lab-card' }, [
        h('h4', {}, 'Event ' + ev.label),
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
        var f = fields[i], c = cmp(A[f], B[f]);
        if (c === 0) { rows.push(f + ': ' + A[f] + ' = ' + B[f] + ' → empat, passem al camp següent'); continue; }
        winner = c > 0 ? A : B; decidedBy = f;
        rows.push(f + ': ' + A[f] + (c > 0 ? ' > ' : ' < ') + B[f] + ' → guanya l\'event ' + winner.label);
        break;
      }
      return { rows: rows, winner: winner, decidedBy: decidedBy };
    }
    function render() {
      var cmpFn = mode === 'tuple' ? compareKey : compareVersion;
      var s = steps();
      clear(out);
      out.appendChild(h('h4', {}, 'Comparació camp a camp'));
      out.appendChild(h('ol', { class: 'lab-steps' }, s.rows.map(function (r) { return h('li', {}, r); })));
      if (!s.winner) {
        out.appendChild(h('p', { class: 'lab-warn' }, '⚠️ Els dos events són idèntics a la clau: no hi ha guanyador, i és el mateix event reenviat.'));
        return;
      }
      /* convergència: provem els dos ordres d'arribada */
      var fwd = [A, B].reduce(function (st, e) { return !st || cmpFn(st, e) < 0 ? e : st; }, null);
      var bwd = [B, A].reduce(function (st, e) { return !st || cmpFn(st, e) < 0 ? e : st; }, null);
      out.appendChild(h('p', {}, [
        'Arriba A→B: guanya ', h('strong', {}, fwd.label), ' · arriba B→A: guanya ', h('strong', {}, bwd.label), ' ',
        badge(fwd === bwd, fwd === bwd ? 'convergeix' : 'divergeix')
      ]));
      if (s.decidedBy === 'id') {
        out.appendChild(h('p', { class: 'lab-warn' }, "⚠️ Ho ha decidit l'UUID. És determinista, però arbitrari: tots els nodes trien el mateix guanyador, i no hi ha cap garantia que sigui el que el negoci esperava."));
      }
      if (mode === 'tuple' && s.decidedBy === 'at' && A.seq !== B.seq && (A.at > B.at) !== (A.seq > B.seq)) {
        out.appendChild(h('p', { class: 'lab-warn' }, "⚠️ El rellotge i la versió no coincideixen: guanya l'event amb la data més alta, tot i tenir la versió més baixa. Prova la clau «només versió»."));
      }
    }

    box.appendChild(h('p', { class: 'lab-hint' }, 'Edita dos events i mira com es comparen. Prova els escenaris predefinits.'));
    box.appendChild(h('div', { class: 'lab-actions' }, Object.keys(PRESETS).map(function (k) {
      return btn(PRESETS[k].label, function () { load(PRESETS[k]); });
    })));
    var sel = h('select', { 'aria-label': "Clau d'ordre" }, [
      h('option', { value: 'tuple' }, '(data, seq, id)'),
      h('option', { value: 'version' }, '(seq, id) — versió de l\'agregat')
    ]);
    sel.addEventListener('change', function () { mode = sel.value; render(); });
    box.appendChild(h('label', { class: 'lab-check' }, ["Clau d'ordre: ", sel]));
    box.appendChild(form);
    box.appendChild(out);
    build();
  }

  var LABS = { reorder: labReorder, dedupe: labDedupe, tuple: labTuple };
  function mount() {
    [].forEach.call(document.querySelectorAll('[data-lab]'), function (box) {
      var fn = LABS[box.getAttribute('data-lab')];
      if (fn && !box.hasChildNodes()) { fn(box); }
    });
  }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', mount); } else { mount(); }
})(this);
