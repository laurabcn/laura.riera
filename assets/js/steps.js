/* Targetes amb «Següent»: converteix <div class="stepper"> amb <section class="step">
 * en un recorregut pas a pas. Sense JavaScript, totes les targetes es veuen seguides. */
(function () {
  'use strict';
  var TEXT = {
    ca: { prev: '← Anterior', next: 'Següent →', step: 'Pas' },
    es: { prev: '← Anterior', next: 'Siguiente →', step: 'Paso' },
    en: { prev: '← Previous', next: 'Next →', step: 'Step' }
  };
  var L = TEXT[(document.documentElement.lang || 'en').slice(0, 2)] || TEXT.en;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) { n.className = cls; }
    if (text != null) { n.textContent = text; }
    return n;
  }

  function init(box) {
    var steps = [].slice.call(box.querySelectorAll(':scope > .step'));
    if (steps.length < 2 || box.classList.contains('js')) { return; }
    var current = 0;
    var dots = el('div', 'step-dots');
    var prev = el('button', 'lab-btn', L.prev), next = el('button', 'lab-btn primary', L.next);
    prev.type = next.type = 'button';
    var nav = el('div', 'step-nav');
    nav.appendChild(prev); nav.appendChild(next);

    var dotBtns = steps.map(function (s, i) {
      var b = el('button', 'step-dot', (i + 1) + ' · ' + (s.getAttribute('data-title') || (L.step + ' ' + (i + 1))));
      b.type = 'button';
      b.addEventListener('click', function () { go(i, false); });
      dots.appendChild(b);
      return b;
    });

    function go(i, scroll) {
      current = Math.max(0, Math.min(steps.length - 1, i));
      steps.forEach(function (s, k) { s.classList.toggle('is-active', k === current); });
      dotBtns.forEach(function (b, k) {
        b.classList.toggle('active', k === current);
        b.classList.toggle('done', k < current);
        if (k === current) { b.setAttribute('aria-current', 'step'); } else { b.removeAttribute('aria-current'); }
      });
      prev.disabled = current === 0;
      next.disabled = current === steps.length - 1;
      if (scroll) { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }
    prev.addEventListener('click', function () { go(current - 1, true); });
    next.addEventListener('click', function () { go(current + 1, true); });

    box.insertBefore(dots, box.firstChild);
    box.appendChild(nav);
    box.classList.add('js');
    go(0, false);
  }

  function mount() { [].forEach.call(document.querySelectorAll('.stepper'), init); }
  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', mount); } else { mount(); }
})();
