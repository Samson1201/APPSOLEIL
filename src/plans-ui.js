// Onglet « Bons plans » : liste, votes, publication.
import { api, errorMessage } from './api.js';
import { session } from './session.js';
import { $, el, openModal, setText, timeAgo, toast } from './ui.js';

export const CATEGORIES = {
  happy_hour: { emoji: '🍻', label: 'Happy hour' },
  student: { emoji: '🎓', label: 'Réduc étudiante' },
  party: { emoji: '🎉', label: 'Soirée' },
  food: { emoji: '🍕', label: 'Food' },
  other: { emoji: '✨', label: 'Autre' },
};

/**
 * @param places     lieux de la ville (pour lier un plan à un lieu)
 * @param showPlace  (placeId) => montre le lieu sur la carte
 * @param openAuth   ({ reason }) => Promise<boolean>
 * @param openPanel  () => affiche l'onglet « Bons plans »
 */
export function initPlans({ places, showPlace, openAuth, openPanel }) {
  const ui = {
    list: $('plans-list'),
    add: $('plan-add'),
    filter: $('plans-filter'),
    sortBtns: [...document.querySelectorAll('[data-sort]')],
  };
  const placeById = new Map(places.map((p) => [p.id, p]));

  const state = {
    plans: [],
    voted: new Set(),
    mine: new Set(),
    sort: 'top',
    filter: null, // { type: 'place', id } | { type: 'mine' }
    loading: false,
    loadedAt: 0,
    error: null,
  };
  const listeners = new Set();

  // ---------- Données ----------
  let pending = null; // chargement en cours
  function load() {
    pending = doLoad().finally(() => (pending = null));
    return pending;
  }
  async function doLoad() {
    if (!session.configured) {
      state.error = 'NON_CONFIGURE';
      return render();
    }
    state.loading = true;
    render();
    const city = session.city.id;
    try {
      const [plans, activity] = await Promise.all([
        api.plans(city),
        session.user ? api.myActivity(session.token, city).catch(onSessionError) : null,
      ]);
      state.plans = plans ?? [];
      state.voted = new Set(activity?.voted ?? []);
      state.mine = new Set(activity?.mine ?? []);
      state.error = null;
      state.loadedAt = Date.now();
    } catch (err) {
      state.error = err.code;
    }
    state.loading = false;
    render();
    listeners.forEach((fn) => fn());
  }

  function onSessionError(err) {
    if (err.code === 'SESSION') session.forget();
    return null;
  }

  session.subscribe(() => load());

  // ---------- Affichage ----------
  ui.sortBtns.forEach((b) =>
    b.addEventListener('click', () => {
      state.sort = b.dataset.sort;
      render();
    })
  );

  function visiblePlans() {
    let list = state.plans;
    if (state.filter?.type === 'place') list = list.filter((p) => p.place_id === state.filter.id);
    if (state.filter?.type === 'mine') list = list.filter((p) => state.mine.has(p.id));
    const byDate = (a, b) => new Date(b.created_at) - new Date(a.created_at);
    return [...list].sort(state.sort === 'new' ? byDate : (a, b) => b.votes - a.votes || byDate(a, b));
  }

  function renderFilter() {
    const f = state.filter;
    ui.filter.hidden = !f;
    if (!f) return;
    const label = f.type === 'mine' ? 'Mes bons plans' : `📍 ${placeById.get(f.id)?.name ?? 'Lieu'}`;
    const clear = el('button', { type: 'button', className: 'chip-clear', textContent: '✕' });
    clear.setAttribute('aria-label', 'Retirer le filtre');
    clear.addEventListener('click', () => {
      state.filter = null;
      render();
    });
    ui.filter.replaceChildren(el('span', { textContent: label }), clear);
  }

  function planCard(p) {
    const cat = CATEGORIES[p.category] ?? CATEGORIES.other;
    const place = p.place_id && placeById.get(p.place_id);
    const voted = state.voted.has(p.id);
    const vote = el('button', { type: 'button', className: `vote ${voted ? 'is-on' : ''}`, textContent: `👍 ${p.votes}` });
    vote.setAttribute('aria-pressed', String(voted));
    vote.setAttribute('aria-label', `${voted ? 'Retirer mon vote' : 'Voter pour ce plan'} (${p.votes} votes)`);
    vote.addEventListener('click', () => toggleVote(p));

    let placeNode = null;
    if (place) {
      placeNode = el('button', { type: 'button', className: 'plan-place', textContent: `📍 ${place.name}` });
      placeNode.addEventListener('click', () => showPlace(place.id));
    } else if (p.place_name) {
      placeNode = el('span', { className: 'plan-place is-static', textContent: `📍 ${p.place_name}` });
    }

    let del = null;
    if (state.mine.has(p.id)) {
      del = el('button', { type: 'button', className: 'link-btn', textContent: 'Supprimer' });
      del.addEventListener('click', () => removePlan(p));
    }

    return el(
      'li',
      { className: 'plan' },
      el(
        'div',
        { className: 'plan-top' },
        el('span', { className: 'plan-cat', textContent: `${cat.emoji} ${cat.label}` }),
        el('span', { className: 'plan-time', textContent: timeAgo(p.created_at) })
      ),
      el('h3', { className: 'plan-title', textContent: p.title }),
      p.details && el('p', { className: 'plan-details', textContent: p.details }),
      placeNode,
      el(
        'div',
        { className: 'plan-foot' },
        el('span', { className: 'plan-author', textContent: `par ${p.author_name}` }),
        del,
        vote
      )
    );
  }

  function render() {
    ui.sortBtns.forEach((b) => b.classList.toggle('is-on', b.dataset.sort === state.sort));
    renderFilter();
    if (state.error) {
      ui.list.replaceChildren(el('li', { className: 'empty', textContent: errorMessage({ code: state.error }) }));
      return;
    }
    if (state.loading && !state.plans.length) {
      ui.list.replaceChildren(el('li', { className: 'empty', textContent: 'Chargement des bons plans…' }));
      return;
    }
    const list = visiblePlans();
    if (!list.length) {
      const msg =
        state.filter?.type === 'mine'
          ? 'Tu n’as encore publié aucun bon plan.'
          : state.filter?.type === 'place'
            ? 'Aucun bon plan pour ce lieu. Partage le premier\u00a0!'
            : `Aucun bon plan à ${session.city.name} pour l’instant. Sois le premier à en partager un\u00a0!`;
      ui.list.replaceChildren(el('li', { className: 'empty', textContent: msg }));
      return;
    }
    ui.list.replaceChildren(...list.map(planCard));
  }

  // ---------- Actions ----------
  async function requireLogin(reason) {
    if (session.user) return true;
    return openAuth({ reason });
  }

  async function toggleVote(plan) {
    if (!(await requireLogin('Connecte-toi pour voter pour tes bons plans préférés.'))) return;
    // juste après une connexion, la liste se recharge : on attend pour partir des bons chiffres
    if (pending) await pending;
    const p = state.plans.find((x) => x.id === plan.id);
    if (!p) return;
    const was = state.voted.has(p.id);
    // affichage immédiat, corrigé par la réponse du serveur
    was ? state.voted.delete(p.id) : state.voted.add(p.id);
    p.votes += was ? -1 : 1;
    render();
    try {
      const res = await api.toggleVote(session.token, p.id);
      p.votes = res.votes;
      res.voted ? state.voted.add(p.id) : state.voted.delete(p.id);
    } catch (err) {
      was ? state.voted.add(p.id) : state.voted.delete(p.id);
      p.votes += was ? 1 : -1;
      toast(errorMessage(err));
      onSessionError(err);
    }
    render();
  }

  async function removePlan(p) {
    if (!confirm(`Supprimer « ${p.title} » ?`)) return;
    try {
      await api.deletePlan(session.token, p.id);
      state.plans = state.plans.filter((x) => x.id !== p.id);
      state.mine.delete(p.id);
      render();
      listeners.forEach((fn) => fn());
      toast('Bon plan supprimé.');
    } catch (err) {
      toast(errorMessage(err));
      onSessionError(err);
    }
  }

  async function openAdd(placeId = state.filter?.type === 'place' ? state.filter.id : null) {
    if (!(await requireLogin('Connecte-toi pour partager un bon plan.'))) return;

    const title = el('input', { type: 'text', maxLength: 80, required: true, placeholder: 'Ex. : pinte à 4 € avant 20 h' });
    title.setAttribute('autofocus', '');
    let category = 'happy_hour';
    const catBtns = Object.entries(CATEGORIES).map(([key, c]) => {
      const b = el('button', { type: 'button', className: 'chip', textContent: `${c.emoji} ${c.label}` });
      b.dataset.key = key;
      b.addEventListener('click', () => {
        category = key;
        catBtns.forEach((x) => x.classList.toggle('is-on', x.dataset.key === key));
      });
      b.classList.toggle('is-on', key === category);
      return b;
    });
    const place = el('select', {}, el('option', { value: '', textContent: '— Aucun lieu précis —' }));
    for (const p of [...places].sort((a, b) => a.name.localeCompare(b.name, 'fr'))) {
      place.append(el('option', { value: p.id, textContent: p.name, selected: p.id === placeId }));
    }
    const details = el('textarea', {
      maxLength: 500,
      rows: 3,
      placeholder: 'Jours, horaires, conditions… Ex. : du lundi au jeudi, sur présentation de la carte étudiante.',
    });
    const counter = el('span', { className: 'field-help', textContent: '0 / 500' });
    details.addEventListener('input', () => setText(counter, `${details.value.length} / 500`));
    const error = el('p', { className: 'form-error' });
    const submit = el('button', { type: 'submit', className: 'cta', textContent: 'Publier' });

    const form = el(
      'form',
      { className: 'form', noValidate: true },
      el('label', { className: 'field' }, el('span', { className: 'field-name', textContent: 'Le bon plan' }), title),
      el('div', { className: 'field' }, el('span', { className: 'field-name', textContent: 'Catégorie' }), el('div', { className: 'chips chips-wrap' }, ...catBtns)),
      el('label', { className: 'field' }, el('span', { className: 'field-name', textContent: 'Où ?' }), place),
      el('label', { className: 'field' }, el('span', { className: 'field-name', textContent: 'Détails (facultatif)' }), details, counter),
      error,
      submit
    );
    const modal = openModal({ title: `Nouveau bon plan · ${session.city.name}`, body: form });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      const t = title.value.trim();
      if (t.length < 3) return (error.textContent = 'Décris ton bon plan en quelques mots (3 caractères minimum).');
      const chosen = place.value ? placeById.get(place.value) : null;
      submit.disabled = true;
      try {
        await api.createPlan(session.token, {
          city: session.city.id,
          category,
          title: t,
          details: details.value.trim(),
          placeId: chosen?.id ?? null,
          placeName: chosen?.name ?? null,
        });
        modal.close();
        toast('Bon plan publié, merci\u00a0!');
        state.sort = 'new';
        await load();
      } catch (err) {
        error.textContent = errorMessage(err);
        if (err.code === 'SESSION') {
          session.forget();
          modal.close();
        }
      } finally {
        submit.disabled = false;
      }
    });
  }

  ui.add.addEventListener('click', () => openAdd());

  load();

  return {
    /** Nombre de plans liés à un lieu. */
    countFor: (placeId) => state.plans.filter((p) => p.place_id === placeId).length,
    /** Montre les plans d'un lieu dans le panneau. */
    showForPlace(placeId) {
      state.filter = { type: 'place', id: placeId };
      render();
      openPanel();
    },
    showMine() {
      state.filter = { type: 'mine' };
      render();
      openPanel();
    },
    openAdd,
    /** Rafraîchit si les données ont plus d'une minute. */
    refreshIfStale() {
      if (Date.now() - state.loadedAt > 60_000 && !state.loading) load();
    },
    onChange: (fn) => listeners.add(fn),
  };
}
