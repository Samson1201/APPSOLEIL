import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import SunCalc from 'suncalc';
import './style.css';
import { initPlaces } from './places-ui.js';
import { initPlans } from './plans-ui.js';
import { initAccount } from './account-ui.js';
import { session } from './session.js';
import { el } from './ui.js';

// Vieille ville de Chambéry (Fontaine des Éléphants)
const PLACE = { lng: 5.9213, lat: 45.5658 };
const TZ = 'Europe/Paris';
const DEG = 180 / Math.PI;

const $ = (id) => document.getElementById(id);
const els = {
  date: $('date'),
  today: $('today'),
  slider: $('slider'),
  play: $('play'),
  time: $('time'),
  sunInfo: $('sun-info'),
  sunrise: $('sunrise'),
  sunset: $('sunset'),
  error: $('error'),
};

// Le token vient uniquement du fichier .env (VITE_MAPBOX_TOKEN)
const token = import.meta.env.VITE_MAPBOX_TOKEN;
if (!token) {
  els.error.textContent =
    'Token Mapbox manquant : ajoutez VITE_MAPBOX_TOKEN dans le fichier .env puis relancez « npm run dev ».';
  els.error.hidden = false;
  throw new Error('VITE_MAPBOX_TOKEN manquant');
}
mapboxgl.accessToken = token;

const map = new mapboxgl.Map({
  container: 'map',
  style: 'mapbox://styles/mapbox/standard',
  config: {
    basemap: {
      show3dObjects: true,
      showPointOfInterestLabels: false,
    },
  },
  center: [PLACE.lng, PLACE.lat],
  zoom: 16.6,
  pitch: 60,
  bearing: -25,
  maxPitch: 85,
  antialias: true,
});

// ---------- Temps ----------
let sunrise; // Date
let sunset; // Date
let places = null; // liste des lieux + ensoleillement (initPlaces)
let styleReady = false;

const fmtTime = (d) =>
  d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: TZ });

const toInputDate = (d) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function selectedDay() {
  const [y, m, d] = els.date.value.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function sliderDate() {
  return new Date(sunrise.getTime() + Number(els.slider.value) * 60_000);
}

/** Recalcule lever/coucher pour la date choisie et règle la plage du slider. */
function updateDay(keepRatio = true) {
  const ratio = keepRatio ? Number(els.slider.value) / Number(els.slider.max || 1) : null;
  const times = SunCalc.getTimes(selectedDay(), PLACE.lat, PLACE.lng);
  sunrise = times.sunrise;
  sunset = times.sunset;
  const minutes = Math.round((sunset - sunrise) / 60_000);
  els.slider.max = String(minutes);
  if (ratio !== null) els.slider.value = String(Math.round(ratio * minutes));
  els.sunrise.textContent = `☀︎↑ ${fmtTime(sunrise)}`;
  els.sunset.textContent = `${fmtTime(sunset)} ☀︎↓`;
  places?.setDay(sunrise, sunset);
}

function setSliderTo(date) {
  const min = Math.round((date - sunrise) / 60_000);
  els.slider.value = String(Math.max(0, Math.min(Number(els.slider.max), min)));
}

// ---------- Lumière ----------
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

function applySun() {
  const date = sliderDate();
  const pos = SunCalc.getPosition(date, PLACE.lat, PLACE.lng);

  // SunCalc : azimut depuis le sud, sens horaire (vers l'ouest), en radians.
  // Mapbox : azimut depuis le nord, sens horaire, en degrés.
  const azimuth = (pos.azimuth * DEG + 180 + 360) % 360;
  const altitude = pos.altitude * DEG;
  // Mapbox : angle polaire, 0° = zénith, 90° = horizon.
  const polar = Math.min(89, Math.max(0, 90 - altitude));

  // Soleil caché derrière les montagnes ? (ligne d'horizon IGN, une fois chargée)
  const horizon = places?.horizonAt(azimuth);
  const behindRelief = horizon != null && altitude > 0 && altitude <= horizon;

  // 0 au ras de l'horizon → 1 quand le soleil est haut (~35°)
  const h = Math.min(1, Math.max(0, altitude / 35));
  const sunColor = mix([255, 150, 80], [255, 250, 240], h);
  const ambientColor = behindRelief ? [200, 212, 235] : mix([255, 205, 170], [220, 232, 255], h);

  els.time.textContent = fmtTime(date);
  els.sunInfo.textContent = behindRelief
    ? `derrière le relief · élév. ${altitude.toFixed(0)}°`
    : `élév. ${Math.max(0, altitude).toFixed(0)}° · azim. ${azimuth.toFixed(0)}°`;
  places?.setTime(date);

  if (!styleReady) return;
  map.setLights([
    {
      id: 'ambient',
      type: 'ambient',
      properties: {
        color: rgb(ambientColor),
        intensity: behindRelief ? 0.55 : 0.35 + 0.25 * h,
      },
    },
    {
      id: 'sun',
      type: 'directional',
      properties: {
        direction: [azimuth, polar],
        color: rgb(sunColor),
        intensity: behindRelief ? 0.08 : 0.45 + 0.4 * h,
        'cast-shadows': true,
        'shadow-intensity': 1,
      },
    },
  ]);
}

// ---------- Lecture automatique ----------
let playing = false;
let rafId = 0;

function step() {
  const next = Number(els.slider.value) + 2; // 2 min par image
  if (next > Number(els.slider.max)) {
    stop();
    return;
  }
  els.slider.value = String(next);
  applySun();
  rafId = requestAnimationFrame(step);
}

function play() {
  if (Number(els.slider.value) >= Number(els.slider.max)) els.slider.value = '0';
  playing = true;
  els.play.textContent = '❚❚';
  els.play.setAttribute('aria-label', 'Pause');
  rafId = requestAnimationFrame(step);
}

function stop() {
  playing = false;
  cancelAnimationFrame(rafId);
  els.play.textContent = '▶';
  els.play.setAttribute('aria-label', 'Lecture');
}

// ---------- Événements ----------
function goToNow() {
  const now = new Date();
  els.date.value = toInputDate(now);
  updateDay(false);
  setSliderTo(now);
}

els.slider.addEventListener('input', () => {
  if (playing) stop();
  applySun();
});

els.date.addEventListener('change', () => {
  if (!els.date.value) return;
  updateDay(true);
  applySun();
});

els.today.addEventListener('click', () => {
  stop();
  goToNow();
  applySun();
});

els.play.addEventListener('click', () => (playing ? stop() : play()));

// ---------- Carte ----------
goToNow();
let plans = null; // onglet « Bons plans »
places = initPlaces(map, {
  onReady: applySun,
  // clic sur une proposition : le slider se cale sur le premier moment au soleil
  onPickTime: (date) => {
    stop();
    setSliderTo(date);
    applySun();
  },
  // dans la fiche d'un lieu : ses bons plans
  popupExtra: (p) => {
    if (!plans) return null;
    const n = plans.countFor(p.id);
    const btn = el('button', {
      type: 'button',
      className: 'pop-plans',
      textContent: n ? `🎓 Voir ${n} bon${n > 1 ? 's' : ''} plan${n > 1 ? 's' : ''}` : '＋ Partager un bon plan ici',
    });
    btn.addEventListener('click', () => (n ? plans.showForPlace(p.id) : plans.openAdd(p.id)));
    return btn;
  },
  onTab: (tab) => tab === 'plans' && plans?.refreshIfStale(),
});

// ---------- Comptes et bons plans ----------
const account = initAccount({ onShowMyPlans: () => plans.showMine() });
plans = initPlans({
  places: places.places,
  showPlace: (id) => places.showPlace(id),
  openAuth: account.openAuth,
  openPanel: () => places.openPanel('plans'),
});
plans.onChange(() => places.refreshPopup());

function applyCity(reason) {
  const city = session.city;
  document.getElementById('panel-title').textContent = `Bons plans · ${city.name}`;
  document.title = `Bons plans étudiants · ${city.name}`;
  // la carte suit la ville préférée (seulement si elle change)
  if (reason !== 'init' && reason !== 'logout') {
    const c = map.getCenter();
    const far = Math.hypot(c.lng - city.lng, c.lat - city.lat) > 0.05;
    if (far) map.flyTo({ center: [city.lng, city.lat], zoom: city.zoom, pitch: 60, essential: true });
  }
}
session.subscribe(applyCity);
applyCity('init');
session.init();
places.setDay(sunrise, sunset);
applySun();

map.on('style.load', () => {
  map.addSource('mapbox-dem', {
    type: 'raster-dem',
    url: 'mapbox://mapbox.mapbox-terrain-dem-v1',
    tileSize: 512,
    maxzoom: 14,
  });
  map.setTerrain({ source: 'mapbox-dem', exaggeration: 1.2 });
  styleReady = true;
  applySun();
});

map.on('error', (e) => {
  if (e?.error?.status === 401) {
    els.error.textContent = 'Token Mapbox invalide (401). Vérifiez VITE_MAPBOX_TOKEN dans .env.';
    els.error.hidden = false;
  }
});
