// Shared by all public pages: mobile nav menu toggle
document.querySelectorAll('[data-nav-toggle]').forEach(btn =>
  btn.addEventListener('click', () => document.querySelector('.nav-links').classList.toggle('open')));

// Phones: list tables (class table-stack) show one card per row, so each cell needs
// its column heading (data-label). Any table still wider than the screen gets a
// "swipe" hint under it. Tables drawn later by page scripts are picked up too.
(function () {
  function label(table) {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    table.querySelectorAll('tbody tr').forEach(tr =>
      [...tr.children].forEach((td, i) => { if (!td.hasAttribute('data-label')) td.setAttribute('data-label', heads[i] || ''); }));
  }
  function hint(wrap) {
    const wide = wrap.scrollWidth > wrap.clientWidth + 2;
    let h = wrap.nextElementSibling;
    if (!h || !h.classList.contains('swipe-hint')) h = null;
    if (wide && !h) wrap.insertAdjacentHTML('afterend', '<p class="swipe-hint">Swipe the table sideways to see more →</p>');
    if (!wide && h) h.remove();
  }
  let queued = false;
  function run() {
    queued = false;
    document.querySelectorAll('table.table-stack').forEach(label);
    document.querySelectorAll('.table-wrap').forEach(hint);
  }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
  run();
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  addEventListener('resize', later);
})();
