// État partagé : utilisateur connecté, jeton, ville choisie, liste des villes.
import { api, configured } from './api.js';

const TOKEN_KEY = 'bp.token';
const CITY_KEY = 'bp.city';

// Utilisées tant que la base n'a pas répondu (ou si elle n'est pas configurée)
const DEFAULT_CITIES = [
  { id: 'chambery', name: 'Chambéry', lat: 45.5658, lng: 5.9213, zoom: 16.6, active: true },
  { id: 'annecy', name: 'Annecy', lat: 45.8987, lng: 6.1258, zoom: 16.4, active: false },
  { id: 'grenoble', name: 'Grenoble', lat: 45.1903, lng: 5.7266, zoom: 16, active: false },
  { id: 'lyon', name: 'Lyon', lat: 45.764, lng: 4.8357, zoom: 15.5, active: false },
];

const state = {
  token: localStorage.getItem(TOKEN_KEY),
  user: null,
  cities: DEFAULT_CITIES,
  cityId: localStorage.getItem(CITY_KEY) || 'chambery',
};
const listeners = new Set();
const emit = (reason) => listeners.forEach((fn) => fn(reason));

function setAuth(token, user) {
  state.token = token;
  state.user = user;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (user?.city_id) setLocalCity(user.city_id);
}

function setLocalCity(id) {
  state.cityId = id;
  localStorage.setItem(CITY_KEY, id);
}

export const session = {
  configured,
  get user() {
    return state.user;
  },
  get token() {
    return state.token;
  },
  get cities() {
    return state.cities;
  },
  get city() {
    return state.cities.find((c) => c.id === state.cityId) ?? state.cities[0];
  },
  /** fn(raison) : 'init' | 'login' | 'logout' | 'city' */
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  async init() {
    if (!configured) return emit('init');
    try {
      const cities = await api.cities();
      if (cities?.length) state.cities = cities;
    } catch {
      /* on garde la liste par défaut */
    }
    if (!session.city.active) setLocalCity(state.cities.find((c) => c.active)?.id ?? 'chambery');
    if (state.token) {
      try {
        const user = await api.me(state.token);
        setAuth(user ? state.token : null, user);
      } catch (err) {
        if (err.code !== 'RESEAU') setAuth(null, null);
      }
    }
    emit('init');
  },

  async register(first, last, pin, cityId) {
    const res = await api.register(first, last, pin, cityId);
    setAuth(res.token, res.user);
    emit('login');
    return res.user;
  },

  async login(first, last, pin) {
    const res = await api.login(first, last, pin);
    setAuth(res.token, res.user);
    emit('login');
    return res.user;
  },

  async verifyPin(pin) {
    try {
      await api.verifyPin(state.token, pin);
    } catch (err) {
      if (err.code === 'SESSION') this.forget();
      throw err;
    }
  },

  async logout() {
    const token = state.token;
    setAuth(null, null);
    emit('logout');
    if (token) api.logout(token).catch(() => {});
  },

  /** Jeton expiré côté serveur : on oublie la session locale. */
  forget() {
    if (!state.user) return;
    setAuth(null, null);
    emit('logout');
  },

  async setCity(id) {
    if (state.user) {
      const res = await api.setCity(state.token, id);
      state.user = res.user;
    }
    setLocalCity(id);
    emit('city');
  },
};
