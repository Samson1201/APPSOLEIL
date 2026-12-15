import mapboxgl from 'mapbox-gl';
import { KINDS, loadPlaces, normalize } from './places.js';

const DESKTOP = window.matchMedia('(min-width: 820px)');
const SIDEBAR_WIDTH = 372; // largeur de la barre latérale + marge (cf. style.css)

const $ = (id) => document.getElementById(id);

/** Crée un élément DOM : el('div', { className: 'x' }, enfant1, 'texte'…) */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}

// « Mo-Sa 16:30-01:30 » (format OpenStreetMap) → « Lu-Sa 16:30-01:30 »
const DAYS = { Mo: 'Lu', Tu: 'Ma', We: 'Me', Th: 'Je', Fr: 'Ve', Sa: 'Sa', Su: 'Di', PH: 'fériés' };
const frenchHours = (h) =>
  h
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => DAYS[d])
    .replace(/\boff\b/g, 'fermé')
    .replace(/;\s*/g, ' · ');

const safeUrl = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);

export function initPlaces(map) {
  const places = loadPlaces();
  const ui = {
    sheet: $('places'),
    open: $('places-open'),
    close: $('places-close'),
    search: $('search'),
    chips: $('chips'),
    count: $('places-count'),
    list: $('places-list'),
  };

  const state = { query: '', kind: 'all', terraceOnly: false, activeId: null };
  const markers = new Map(); // id → { marker, el }
  const items = new Map(); // id → <li>
  const popup = new mapboxgl.Popup({ offset: 16, maxWidth: '260px', focusAfterOpen: false });

  // ---------- Filtres ----------
  const chipDefs = [
    { key: 'all', label: 'Tous' },
    ...Object.entries(KINDS)
      .filter(([k]) => places.some((p) => p.kind === k))
      .map(([k, v]) => ({ key: k, label: v.plural })),
  ];

  const chipEls = chipDefs.map(({ key, label }) => {
    const b = el('button', { type: 'button', className: 'chip', textContent: label });
    b.dataset.kind = key;
    b.addEventListener('click', () => {
      state.kind = key;
      render();
    });
    return b;
  });
  const terraceChip = el('button', { type: 'button', className: 'chip chip-sun', textContent: '☀︎ Terrasse' });
  terraceChip.addEventListener('click', () => {
    state.terraceOnly = !state.terraceOnly;
    render();
  });
  ui.chips.append(...chipEls, terraceChip);

  const matches = (p) => {
    if (state.kind !== 'all' && p.kind !== state.kind) return false;
    if (state.terraceOnly && p.terrace !== true) return false;
    if (!state.query) return true;
    const haystack = normalize(`${p.name} ${p.address ?? ''} ${KINDS[p.kind].label}`);
    return state.query.split(/\s+/).every((w) => haystack.includes(w));
  };

  // ---------- Marqueurs ----------
  for (const p of places) {
    const node = el('button', { type: 'button', className: 'marker', title: p.name });
    node.style.setProperty('--c', KINDS[p.kind].color);
    node.setAttribute('aria-label', p.name);
    if (p.terrace) node.classList.add('has-terrace');
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      select(p, { fromMap: true });
    });
    const marker = new mapboxgl.Marker({ element: node, anchor: 'center' })
      .setLngLat([p.lng, p.lat])
      .addTo(map);
    markers.set(p.id, { marker, el: node });
  }

  // ---------- Liste ----------
  for (const p of places) {
    const kind = KINDS[p.kind];
    const sub = [kind.label, p.address].filter(Boolean).join(' · ');
    const badge =
      p.terrace === true
        ? el('span', { className: 'badge badge-sun', textContent: 'Terrasse' })
        : p.terrace === false
          ? el('span', { className: 'badge', textContent: 'Sans terrasse' })
          : null;
    const btn = el(
      'button',
      { type: 'button', className: 'place' },
      el('span', { className: 'dot' }),
      el(
        'span',
        { className: 'place-text' },
        el('span', { className: 'place-name', textContent: p.name }),
        el('span', { className: 'place-sub', textContent: sub })
      ),
      badge
    );
    btn.style.setProperty('--c', kind.color);
    btn.addEventListener('click', () => select(p));
    const li = el('li', {}, btn);
    items.set(p.id, li);
    ui.list.append(li);
  }
  const empty = el('li', { className: 'empty', textContent: 'Aucun lieu ne correspond.' });
  ui.list.append(empty);

  function render() {
    let shown = 0;
    for (const p of places) {
      const ok = matches(p);
      items.get(p.id).hidden = !ok;
      markers.get(p.id).el.hidden = !ok;
      if (ok) shown++;
    }
    empty.hidden = shown > 0;
    chipEls.forEach((c) => c.classList.toggle('is-on', c.dataset.kind === state.kind));
    terraceChip.classList.toggle('is-on', state.terraceOnly);
    const withTerrace = places.filter((p) => p.terrace).length;
    ui.count.textContent =
      shown === places.length
        ? `${places.length} lieux · ${withTerrace} avec terrasse connue`
        : `${shown} lieu${shown > 1 ? 'x' : ''} sur ${places.length}`;
  }

  // ---------- Sélection ----------
  function popupContent(p) {
    const kind = KINDS[p.kind];
    const terrace =
      p.terrace === true ? '☀︎ Terrasse' : p.terrace === false ? 'Pas de terrasse' : 'Terrasse : non renseigné';
    const url = safeUrl(p.website);
    return el(
      'div',
      { className: 'pop' },
      el('strong', { textContent: p.name }),
      el('span', { className: 'pop-kind', textContent: kind.label }),
      el('span', { textContent: terrace }),
      p.address && el('span', { className: 'pop-muted', textContent: p.address }),
      p.hours && el('span', { className: 'pop-muted', textContent: `Horaires : ${frenchHours(p.hours)}` }),
      url && el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Site web ↗' })
    );
  }

  function select(p, { fromMap = false } = {}) {
    if (state.activeId) {
      markers.get(state.activeId)?.el.classList.remove('is-active');
      items.get(state.activeId)?.firstChild.classList.remove('is-active');
    }
    state.activeId = p.id;
    markers.get(p.id).el.classList.add('is-active');
    const item = items.get(p.id).firstChild;
    item.classList.add('is-active');

    if (DESKTOP.matches) {
      if (fromMap) item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else {
      closeSheet();
    }

    map.flyTo({
      center: [p.lng, p.lat],
      zoom: Math.max(map.getZoom(), 17.5),
      pitch: 60,
      padding: cameraPadding(),
      duration: 1400,
      essential: true,
    });
    popup.setLngLat([p.lng, p.lat]).setDOMContent(popupContent(p)).addTo(map);
  }

  // Zone de la carte non masquée par les panneaux
  function cameraPadding() {
    return DESKTOP.matches
      ? { top: 60, bottom: 170, left: SIDEBAR_WIDTH, right: 0 }
      : { top: 70, bottom: 170, left: 0, right: 0 };
  }

  // ---------- Panneau (mobile) ----------
  function openSheet() {
    ui.sheet.classList.add('is-open');
    ui.open.setAttribute('aria-expanded', 'true');
  }
  function closeSheet() {
    ui.sheet.classList.remove('is-open');
    ui.open.setAttribute('aria-expanded', 'false');
    ui.search.blur();
  }

  ui.open.addEventListener('click', openSheet);
  ui.close.addEventListener('click', closeSheet);
  map.on('click', () => !DESKTOP.matches && closeSheet());
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeSheet());

  ui.search.addEventListener('input', () => {
    state.query = normalize(ui.search.value);
    render();
  });
  ui.search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = places.find(matches);
    if (first) select(first);
  });

  // ---------- Disposition ordinateur / mobile ----------
  const applyLayout = () => map.setPadding(DESKTOP.matches ? { left: SIDEBAR_WIDTH } : { left: 0 });
  DESKTOP.addEventListener('change', applyLayout);
  applyLayout();

  render();
}
