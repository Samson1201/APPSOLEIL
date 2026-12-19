import mapboxgl from 'mapbox-gl';
import { KINDS, loadPlaces, normalize } from './places.js';
import { loadSunModel } from './sun.js';
import { DRINKS, recommend, bestMoment } from './recommend.js';
import { $, el, setText } from './ui.js';

const DESKTOP = window.matchMedia('(min-width: 820px)');
const SIDEBAR_WIDTH = 372; // largeur de la barre latérale + marge (cf. style.css)
const TZ = 'Europe/Paris';
const MIN = 60_000;



const fmt = (d) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });

// « Mo-Sa 16:30-01:30 » (format OpenStreetMap) → « Lu-Sa 16:30-01:30 »
const DAYS = { Mo: 'Lu', Tu: 'Ma', We: 'Me', Th: 'Je', Fr: 'Ve', Sa: 'Sa', Su: 'Di', PH: 'fériés' };
const frenchHours = (h) =>
  h
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => DAYS[d])
    .replace(/\boff\b/g, 'fermé')
    .replace(/;\s*/g, ' · ');

const safeUrl = (url) => (/^https?:\/\//i.test(url ?? '') ? url : null);

const STATUS = {
  sun: { badge: '☀︎ Soleil', cls: 'badge-sun', long: '☀︎ Au soleil' },
  shade: { badge: 'Ombre', cls: 'badge-shade', long: "À l'ombre d'un bâtiment" },
  relief: { badge: 'Ombre', cls: 'badge-shade', long: 'Soleil caché par le relief' },
  night: { badge: 'Nuit', cls: 'badge-shade', long: 'Soleil couché' },
};

/**
 * Liste des lieux + marqueurs + ensoleillement.
 * Renvoie { setDay(lever, coucher), setTime(date), horizonAt(azimut) }.
 */
export function initPlaces(map, { onReady, onPickTime, popupExtra, onTab } = {}) {
  const places = loadPlaces();
  const ui = {
    sheet: $('places'),
    open: $('places-open'),
    close: $('places-close'),
    search: $('search'),
    chips: $('chips'),
    count: $('places-count'),
    list: $('places-list'),
    tabPlans: $('tab-plans'),
    viewPlans: $('view-plans'),
    tabFind: $('tab-find'),
    tabList: $('tab-list'),
    viewFind: $('view-find'),
    viewList: $('view-list'),
    drinks: $('drinks'),
    from: $('find-from'),
    to: $('find-to'),
    findDay: $('find-day'),
    summary: $('find-summary'),
    results: $('find-results'),
  };

  const state = {
    query: '',
    kind: 'all',
    terraceOnly: false,
    sunOnly: false,
    activeId: null,
    popupId: null,
    time: null, // Date du slider
    day: null, // [lever, coucher]
  };
  let model = null; // moteur soleil, une fois chargé
  let status = new Map(); // id → 'sun' | 'shade' | 'relief' | 'night'
  let intervals = new Map(); // id → [[début, fin], …]
  let sortedBySun = false;

  const markers = new Map(); // id → { marker, el }
  const items = new Map(); // id → { li, btn, badge, sun }
  const popup = new mapboxgl.Popup({ offset: 16, maxWidth: '270px', focusAfterOpen: false });
  popup.on('close', () => (state.popupId = null));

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
  const sunChip = el('button', { type: 'button', className: 'chip chip-sun', textContent: '☀︎ Au soleil' });
  sunChip.addEventListener('click', () => {
    state.sunOnly = !state.sunOnly;
    render();
    ui.list.scrollTop = 0;
  });
  const terraceChip = el('button', { type: 'button', className: 'chip', textContent: 'Terrasse' });
  terraceChip.addEventListener('click', () => {
    state.terraceOnly = !state.terraceOnly;
    render();
  });
  ui.chips.append(sunChip, ...chipEls, terraceChip);

  const matches = (p) => {
    if (state.kind !== 'all' && p.kind !== state.kind) return false;
    if (state.terraceOnly && p.terrace !== true) return false;
    if (state.sunOnly && status.get(p.id) !== 'sun') return false;
    if (!state.query) return true;
    const haystack = normalize(`${p.name} ${p.address ?? ''} ${KINDS[p.kind].label}`);
    return state.query.split(/\s+/).every((w) => haystack.includes(w));
  };

  // ---------- Ensoleillement : phrases ----------
  /** Plage ensoleillée en cours (tolérance d'un pas d'échantillonnage). */
  const currentRange = (id) =>
    (intervals.get(id) ?? []).find(([a, b]) => a - 5 * MIN <= state.time && state.time <= b.getTime() + 5 * MIN);

  /** Minutes de soleil restantes (pour trier « Au soleil »). */
  const sunLeft = (id) => {
    const r = currentRange(id);
    return r ? r[1] - state.time : 0;
  };

  function sunPhrase(id) {
    if (!model) return 'Calcul de l’ensoleillement…';
    const ranges = intervals.get(id) ?? [];
    if (status.get(id) === 'sun') {
      const r = currentRange(id);
      return r ? `jusqu’à ${fmt(r[1])}` : '';
    }
    const next = ranges.find(([a]) => a > state.time);
    if (next) return `soleil de ${fmt(next[0])} à ${fmt(next[1])}`;
    return ranges.length ? 'plus de soleil aujourd’hui' : 'pas de soleil ce jour-là';
  }

  // ---------- Marqueurs ----------
  for (const p of places) {
    const node = el('button', { type: 'button', className: 'marker', title: p.name });
    node.style.setProperty('--c', KINDS[p.kind].color);
    node.setAttribute('aria-label', p.name);
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      select(p, { fromMap: true });
    });
    const marker = new mapboxgl.Marker({ element: node, anchor: 'center' }).setLngLat([p.lng, p.lat]).addTo(map);
    markers.set(p.id, { marker, el: node });
  }

  // ---------- Liste ----------
  for (const p of places) {
    const kind = KINDS[p.kind];
    const terrace = p.terrace === true ? 'Terrasse' : p.terrace === false ? 'Sans terrasse' : null;
    const sub = [kind.label, terrace, p.address].filter(Boolean).join(' · ');
    const badge = el('span', { className: 'badge' });
    const sun = el('span', { className: 'place-sun' });
    const btn = el(
      'button',
      { type: 'button', className: 'place' },
      el('span', { className: 'dot' }),
      el(
        'span',
        { className: 'place-text' },
        el('span', { className: 'place-name', textContent: p.name }),
        el('span', { className: 'place-sub', textContent: sub }),
        sun
      ),
      badge
    );
    btn.style.setProperty('--c', kind.color);
    btn.addEventListener('click', () => select(p));
    const li = el('li', {}, btn);
    items.set(p.id, { li, btn, badge, sun });
    ui.list.append(li);
  }
  const empty = el('li', { className: 'empty' });
  ui.list.append(empty);

  function render() {
    // ordre : alphabétique, ou plus longue durée de soleil restante avec « Au soleil »
    const order = state.sunOnly ? [...places].sort((a, b) => sunLeft(b.id) - sunLeft(a.id)) : places;
    let shown = 0;
    let sunny = 0;
    for (const p of order) {
      const it = items.get(p.id);
      const st = status.get(p.id);
      const ok = matches(p);
      it.li.hidden = !ok;
      markers.get(p.id).el.hidden = !ok;
      if (state.sunOnly) ui.list.insertBefore(it.li, empty);
      if (ok) shown++;
      if (st === 'sun') sunny++;

      // badge + phrase
      const s = st ? STATUS[st] : null;
      setText(it.badge, s ? s.badge : '');
      it.badge.className = `badge ${s ? s.cls : 'is-empty'}`;
      setText(it.sun, sunPhrase(p.id));
      it.sun.classList.toggle('is-sun', st === 'sun');
      const m = markers.get(p.id).el;
      m.classList.toggle('is-sun', st === 'sun');
      m.classList.toggle('is-shade', !!st && st !== 'sun');
    }
    if (!state.sunOnly && sortedBySun) {
      for (const p of places) ui.list.insertBefore(items.get(p.id).li, empty);
    }
    sortedBySun = state.sunOnly;

    empty.hidden = shown > 0;
    setText(
      empty,
      state.sunOnly && !state.query ? 'Aucune terrasse au soleil à cette heure.' : 'Aucun lieu ne correspond.'
    );
    chipEls.forEach((c) => c.classList.toggle('is-on', c.dataset.kind === state.kind));
    terraceChip.classList.toggle('is-on', state.terraceOnly);
    sunChip.classList.toggle('is-on', state.sunOnly);

    const sunTxt = model ? ` · ${sunny} au soleil` : '';
    setText(
      ui.count,
      shown === places.length ? `${places.length} lieux${sunTxt}` : `${shown} lieu${shown > 1 ? 'x' : ''} sur ${places.length}${sunTxt}`
    );

    if (state.popupId) {
      const p = places.find((x) => x.id === state.popupId);
      if (p) popup.setDOMContent(popupContent(p));
    }
  }

  // ---------- Sélection ----------
  function popupContent(p) {
    const kind = KINDS[p.kind];
    const terrace =
      p.terrace === true ? 'Terrasse' : p.terrace === false ? 'Pas de terrasse' : 'Terrasse : non renseigné';
    const st = status.get(p.id);
    const phrase = sunPhrase(p.id);
    const sunLine = st ? `${STATUS[st].long}${phrase ? ` · ${phrase}` : ''}` : phrase;
    const url = safeUrl(p.website);
    const spot = model?.spot(p.id);
    return el(
      'div',
      { className: 'pop' },
      el('strong', { textContent: p.name }),
      el('span', { className: 'pop-kind', textContent: `${kind.label} · ${terrace}` }),
      el('span', { className: `pop-sun ${st === 'sun' ? 'is-sun' : ''}`, textContent: sunLine }),
      p.address && el('span', { className: 'pop-muted', textContent: p.address }),
      p.hours && el('span', { className: 'pop-muted', textContent: `Horaires : ${frenchHours(p.hours)}` }),
      url && el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Site web ↗' }),
      spot?.moved && el('span', { className: 'pop-note', textContent: 'Emplacement de la terrasse estimé' }),
      popupExtra?.(p)
    );
  }

  const position = (p) => {
    const s = model?.spot(p.id);
    return s ? [s.lng, s.lat] : [p.lng, p.lat];
  };

  function select(p, { fromMap = false } = {}) {
    if (state.activeId) {
      markers.get(state.activeId)?.el.classList.remove('is-active');
      items.get(state.activeId)?.btn.classList.remove('is-active');
    }
    state.activeId = p.id;
    markers.get(p.id).el.classList.add('is-active');
    const { btn } = items.get(p.id);
    btn.classList.add('is-active');

    if (DESKTOP.matches) {
      if (fromMap) btn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else {
      closeSheet();
    }

    const at = position(p);
    map.flyTo({
      center: at,
      zoom: Math.max(map.getZoom(), 17.5),
      pitch: 60,
      padding: cameraPadding(),
      duration: 1400,
      essential: true,
    });
    state.popupId = p.id;
    popup.setLngLat(at).setDOMContent(popupContent(p)).addTo(map);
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

  // ---------- Onglets ----------
  const TABS = {
    plans: [ui.tabPlans, ui.viewPlans],
    find: [ui.tabFind, ui.viewFind],
    list: [ui.tabList, ui.viewList],
  };
  function setTab(tab) {
    state.tab = tab;
    for (const [key, [btn, view]] of Object.entries(TABS)) {
      const on = key === tab;
      view.hidden = !on;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-selected', String(on));
    }
    showRanks();
    onTab?.(tab);
  }
  for (const [key, [btn]] of Object.entries(TABS)) btn.addEventListener('click', () => setTab(key));

  // ---------- « Me proposer » ----------
  const DRINK_KEY = 'terrasses.drink';
  state.tab = 'plans';
  state.drink = DRINKS.find((d) => d.key === localStorage.getItem(DRINK_KEY)) ?? DRINKS[0];
  let picks = []; // résultats affichés

  const drinkBtns = DRINKS.map((d) => {
    const b = el(
      'button',
      { type: 'button', className: 'drink' },
      el('span', { className: 'drink-emoji', textContent: d.emoji }),
      el('span', { className: 'drink-label', textContent: d.label })
    );
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => {
      state.drink = d;
      localStorage.setItem(DRINK_KEY, d.key);
      runFind();
    });
    return [d, b];
  });
  ui.drinks.append(...drinkBtns.map(([, b]) => b));

  const pad = (n) => String(n).padStart(2, '0');
  const toInput = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  /** « 14:30 » → Date du jour choisi */
  function atDay(hhmm) {
    if (!state.day || !/^\d{2}:\d{2}/.test(hhmm)) return null;
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(state.day[0]);
    d.setHours(h, m, 0, 0);
    return d;
  }
  const duration = (min) => {
    const h = Math.floor(min / 60), m = min % 60;
    return h ? `${h} h${m ? ` ${pad(m)}` : ''}` : `${m} min`;
  };

  let timesSet = false;
  function initTimes() {
    if (timesSet || !state.time) return;
    // par défaut : l'heure du slider (arrondie au quart d'heure) et 2 h de créneau
    const from = new Date(state.time);
    from.setMinutes(Math.floor(from.getMinutes() / 15) * 15, 0, 0);
    const to = new Date(Math.min(from.getTime() + 2 * 60 * MIN, new Date(from).setHours(23, 45, 0, 0)));
    ui.from.value = toInput(from);
    ui.to.value = toInput(to);
    timesSet = true;
  }
  ui.from.addEventListener('change', () => {
    // on garde la durée du créneau si l'heure de début dépasse la fin
    if (ui.to.value && ui.from.value >= ui.to.value) {
      const f = atDay(ui.from.value);
      if (f) ui.to.value = toInput(new Date(Math.min(f.getTime() + 2 * 60 * MIN, new Date(f).setHours(23, 45, 0, 0))));
    }
    runFind();
  });
  ui.to.addEventListener('change', runFind);

  function showRanks() {
    for (const { el: m } of markers.values()) delete m.dataset.rank;
    if (state.tab !== 'find') return;
    picks.forEach((r, i) => (markers.get(r.place.id).el.dataset.rank = String(i + 1)));
  }

  function sunBar(r, start, end) {
    const bar = el('span', { className: 'sunbar' });
    const span = end - start;
    for (const [a, b] of r.ranges) {
      const from = Math.max(a, start), to = Math.min(b, end);
      if (to <= from) continue;
      const seg = el('span', { className: 'sunbar-seg' });
      seg.style.left = `${((from - start) / span) * 100}%`;
      seg.style.width = `${((to - from) / span) * 100}%`;
      bar.append(seg);
    }
    return bar;
  }

  function runFind() {
    drinkBtns.forEach(([d, b]) => {
      b.classList.toggle('is-on', d === state.drink);
      b.setAttribute('aria-checked', String(d === state.drink));
    });
    if (state.day) {
      setText(
        ui.findDay,
        new Date(state.day[0]).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ })
      );
    }
    ui.results.replaceChildren();
    picks = [];
    showRanks();
    if (!model || !state.day) {
      setText(ui.summary, 'Calcul de l’ensoleillement…');
      return;
    }
    initTimes();
    const [sunrise, sunset] = state.day;
    let start = atDay(ui.from.value);
    let end = atDay(ui.to.value);
    if (!start || !end) return setText(ui.summary, 'Choisis une heure de début et de fin.');
    if (end <= start) return setText(ui.summary, 'L’heure de fin doit être après l’heure de début.');
    // le soleil ne compte qu'entre le lever et le coucher
    start = new Date(Math.max(start, sunrise));
    end = new Date(Math.min(end, sunset));
    if (end <= start) {
      const best = bestMoment({ places, dayIntervals: intervals, drink: state.drink, sunrise, sunset });
      const tip = best ? ` Meilleur moment ce jour-là : vers ${fmt(best.at)}.` : '';
      return setText(
        ui.summary,
        start >= sunset
          ? `Le soleil est déjà couché à cette heure-là (coucher ${fmt(sunset)}).${tip}`
          : `Le soleil n’est pas encore levé (lever ${fmt(sunrise)}).${tip}`
      );
    }

    const all = recommend({ places, model, drink: state.drink, start, end });
    picks = all.slice(0, 8);
    showRanks();

    if (!picks.length) {
      const best = bestMoment({ places, dayIntervals: intervals, drink: state.drink, sunrise, sunset });
      setText(
        ui.summary,
        best
          ? `Aucune terrasse adaptée au soleil sur ce créneau. Meilleur moment ce jour-là : vers ${fmt(best.at)} (${best.count} terrasse${best.count > 1 ? 's' : ''} au soleil).`
          : 'Aucune terrasse adaptée au soleil ce jour-là.'
      );
      return;
    }
    setText(
      ui.summary,
      `${all.length} terrasse${all.length > 1 ? 's' : ''} au soleil entre ${fmt(start)} et ${fmt(end)}` +
        (all.length > picks.length ? ` · les ${picks.length} meilleures :` : ' :')
    );

    picks.forEach((r, i) => {
      const p = r.place;
      const tags = [
        KINDS[p.kind].label,
        p.terrace === true ? 'Terrasse ✓' : 'Terrasse probable',
        r.open === 'open' ? 'Ouvert' : r.open === 'partial' ? 'Ouvert une partie du créneau' : 'Horaires inconnus',
      ];
      const full = r.sunMin >= r.totalMin - 5;
      const sunTxt = full
        ? `☀︎ Soleil tout le créneau`
        : `☀︎ ${duration(r.sunMin)} de soleil · dès ${fmt(r.firstSun)}`;
      const btn = el(
        'button',
        { type: 'button', className: 'result' },
        el('span', { className: 'rank', textContent: String(i + 1) }),
        el(
          'span',
          { className: 'result-text' },
          el('span', { className: 'place-name', textContent: p.name }),
          el('span', { className: 'place-sub', textContent: tags.join(' · ') }),
          el('span', { className: 'result-sun', textContent: sunTxt }),
          sunBar(r, start.getTime(), end.getTime())
        )
      );
      btn.style.setProperty('--c', KINDS[p.kind].color);
      btn.addEventListener('click', () => {
        // on cale l'heure sur le premier moment au soleil, puis on montre le lieu
        if (r.firstSun) onPickTime?.(r.firstSun);
        select(p);
      });
      ui.results.append(el('li', {}, btn));
    });
  }

  // ---------- Soleil ----------
  function recomputeDay() {
    if (model && state.day) intervals = model.dayIntervals(state.day[0], state.day[1]);
  }
  function recomputeTime() {
    if (model && state.time) status = model.statusAt(new Date(state.time));
  }

  loadSunModel(places)
    .then((m) => {
      model = m;
      for (const p of places) markers.get(p.id).marker.setLngLat(position(p));
      recomputeDay();
      recomputeTime();
      render();
      onReady?.();
      runFind();
    })
    .catch((err) => {
      console.error('Ensoleillement indisponible :', err);
      for (const it of items.values()) setText(it.sun, '');
    });

  render();

  return {
    setDay(sunrise, sunset) {
      state.day = [sunrise, sunset];
      recomputeDay();
      runFind();
    },
    setTime(date) {
      state.time = date.getTime();
      recomputeTime();
      render();
    },
    horizonAt: (az) => (model ? model.horizonAt(az) : null),
    places,
    /** Ouvre le panneau sur un onglet : 'plans' | 'find' | 'list'. */
    openPanel(tab) {
      if (tab) setTab(tab);
      openSheet();
    },
    /** Montre un lieu sur la carte (et sa fiche). */
    showPlace(id) {
      const p = places.find((x) => x.id === id);
      if (p) select(p);
    },
    /** Met à jour la fiche ouverte (ex. nombre de bons plans). */
    refreshPopup() {
      const p = state.popupId && places.find((x) => x.id === state.popupId);
      if (p) popup.setDOMContent(popupContent(p));
    },
  };
}
