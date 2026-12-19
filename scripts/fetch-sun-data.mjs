// Prépare les données nécessaires au calcul soleil / ombre des terrasses :
//  - bâtiments autour des lieux, avec leur hauteur (IGN BD TOPO, licence ouverte Etalab 2.0)
//  - ligne d'horizon des montagnes autour de Chambéry (IGN RGE ALTI)
// Écrit src/data/sun-context.json. Usage : npm run sun-data
// À relancer après « npm run places » ou après avoir ajouté des lieux dans overrides.json.
import { readFile, writeFile } from 'node:fs/promises';

const DATA = new URL('../src/data/', import.meta.url);
const OUT = new URL('sun-context.json', DATA);

const MARGIN_M = 350; // bâtiments gardés jusqu'à cette distance d'un lieu
const DEFAULT_HEIGHT = 12; // m, si l'IGN ne donne pas de hauteur
const HORIZON_MIN_M = 300; // la ligne d'horizon ignore le relief plus proche
const HORIZON_MAX_M = 30_000;
const HORIZON_STEPS = 45; // distances échantillonnées par direction
const EARTH_R = 6_371_000;
const REFRACTION = 0.13;

const UA = { 'User-Agent': 'terrace-map-script/1.0' };

// ---------- Lieux ----------
const places = JSON.parse(await readFile(new URL('places.json', DATA)));
const overrides = JSON.parse(await readFile(new URL('overrides.json', DATA)));
const allPlaces = [...places, ...(overrides.ajouts ?? [])].map((p) => ({
  ...p,
  ...overrides.modifications?.[p.id],
}));

const lat0 = allPlaces.reduce((s, p) => s + p.lat, 0) / allPlaces.length;
const lng0 = allPlaces.reduce((s, p) => s + p.lng, 0) / allPlaces.length;
const M_LAT = 110_540;
const M_LNG = 111_320 * Math.cos((lat0 * Math.PI) / 180);
const toXY = ([lng, lat]) => [(lng - lng0) * M_LNG, (lat - lat0) * M_LAT];
const toLngLat = ([x, y]) => [lng0 + x / M_LNG, lat0 + y / M_LAT];

const placeXY = allPlaces.map((p) => toXY([p.lng, p.lat]));
const xs = placeXY.map((p) => p[0]);
const ys = placeXY.map((p) => p[1]);
const [w, s] = toLngLat([Math.min(...xs) - MARGIN_M, Math.min(...ys) - MARGIN_M]);
const [e, n] = toLngLat([Math.max(...xs) + MARGIN_M, Math.max(...ys) + MARGIN_M]);

async function retry(label, fn) {
  let wait = 3000;
  for (let i = 0; i < 5; i++) {
    try {
      return await fn();
    } catch (err) {
      console.warn(`${label} : ${err.message}, nouvel essai dans ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
      wait *= 2;
    }
  }
  throw new Error(`${label} : abandon après plusieurs essais`);
}

// ---------- Bâtiments IGN ----------
async function fetchBuildings() {
  const all = [];
  const PAGE = 5000;
  for (let start = 0; ; start += PAGE) {
    const url = new URL('https://data.geopf.fr/wfs/ows');
    url.search = new URLSearchParams({
      SERVICE: 'WFS',
      VERSION: '2.0.0',
      REQUEST: 'GetFeature',
      TYPENAMES: 'BDTOPO_V3:batiment',
      SRSNAME: 'EPSG:4326',
      BBOX: `${w},${s},${e},${n},urn:ogc:def:crs:OGC:1.3:CRS84`,
      OUTPUTFORMAT: 'application/json',
      COUNT: String(PAGE),
      STARTINDEX: String(start),
      SORTBY: 'cleabs',
    });
    const page = await retry('IGN bâtiments', async () => {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
    all.push(...page.features);
    console.log(`  bâtiments IGN : ${all.length} / ${page.numberMatched ?? '?'}`);
    if (page.features.length < PAGE) break;
  }
  return all;
}

function buildingTop(props) {
  const ground = props.altitude_minimale_sol;
  const h = props.hauteur;
  const ridge = props.altitude_maximale_toit;
  if (ground == null) return null;
  if (h != null && ridge != null && ridge > ground + h) {
    // entre la gouttière et le faîtage : bonne approximation pour l'ombre d'un toit en pente
    return { ground, top: ground + h + (ridge - ground - h) / 2 };
  }
  if (h != null) return { ground, top: ground + h };
  if (ridge != null) return { ground, top: ridge };
  return { ground, top: ground + DEFAULT_HEIGHT };
}

console.log('Bâtiments (IGN BD TOPO)…');
const features = await fetchBuildings();
const r1 = (v) => Math.round(v * 10) / 10;
const buildings = [];
let noHeight = 0;
for (const f of features) {
  const geom = f.geometry;
  if (!geom) continue;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  const alt = buildingTop(f.properties);
  if (!alt) continue;
  if (f.properties.hauteur == null) noHeight++;
  for (const poly of polys) {
    const rings = poly.map((ring) => ring.map((c) => toXY(c)));
    // garder seulement les bâtiments proches d'un lieu
    const ring0 = rings[0];
    const cx = ring0.reduce((a, p) => a + p[0], 0) / ring0.length;
    const cy = ring0.reduce((a, p) => a + p[1], 0) / ring0.length;
    const near = placeXY.some(([px, py]) => Math.hypot(px - cx, py - cy) < MARGIN_M);
    if (!near) continue;
    buildings.push([r1(alt.ground), r1(alt.top), ...rings.map((ring) => ring.flatMap(([x, y]) => [r1(x), r1(y)]))]);
  }
}
console.log(`  ${buildings.length} bâtiments gardés (${noHeight} sans hauteur IGN → ${DEFAULT_HEIGHT} m)`);

// ---------- Ligne d'horizon (relief) ----------
async function elevations(points) {
  const out = [];
  const BATCH = 1000;
  for (let i = 0; i < points.length; i += BATCH) {
    const chunk = points.slice(i, i + BATCH);
    const body = {
      lon: chunk.map((p) => p[0].toFixed(6)).join('|'),
      lat: chunk.map((p) => p[1].toFixed(6)).join('|'),
      resource: 'ign_rge_alti_wld',
      zonly: 'true',
    };
    const res = await retry('IGN altitude', async () => {
      const r = await fetch('https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json', {
        method: 'POST',
        headers: { ...UA, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    out.push(...res.elevations);
    process.stdout.write(`\r  altitudes : ${out.length} / ${points.length}`);
  }
  process.stdout.write('\n');
  return out;
}

console.log("Ligne d'horizon (IGN RGE ALTI)…");
const dists = Array.from(
  { length: HORIZON_STEPS },
  (_, i) => HORIZON_MIN_M * (HORIZON_MAX_M / HORIZON_MIN_M) ** (i / (HORIZON_STEPS - 1))
);
const samples = [[lng0, lat0]];
for (let az = 0; az < 360; az++) {
  const a = (az * Math.PI) / 180;
  for (const d of dists) samples.push(toLngLat([Math.sin(a) * d, Math.cos(a) * d]));
}
const z = await elevations(samples);
const z0 = z[0] + 2; // œil à ~2 m au-dessus du sol
const horizon = [];
for (let az = 0; az < 360; az++) {
  let max = -5;
  dists.forEach((d, i) => {
    const h = z[1 + az * HORIZON_STEPS + i];
    if (h == null || h < -100) return; // point hors couverture
    const drop = ((d * d) / (2 * EARTH_R)) * (1 - REFRACTION);
    max = Math.max(max, (Math.atan2(h - drop - z0, d) * 180) / Math.PI);
  });
  horizon.push(Math.round(max * 10) / 10);
}
const top = horizon.reduce((b, v, i) => (v > horizon[b] ? i : b), 0);
console.log(`  horizon le plus haut : ${horizon[top]}° vers l'azimut ${top}°`);

await writeFile(
  OUT,
  JSON.stringify({
    source: 'IGN BD TOPO / RGE ALTI — Licence Ouverte Etalab 2.0',
    origin: [Number(lng0.toFixed(6)), Number(lat0.toFixed(6))],
    groundAtOrigin: r1(z[0]),
    horizon,
    buildings,
  }) + '\n'
);
console.log('Écrit src/data/sun-context.json');
