// Moteur soleil / ombre des terrasses.
// Pour un point et une heure donnés : le soleil est-il caché par le relief (ligne d'horizon
// précalculée) ou par un bâtiment (lancer de rayon vers le soleil sur les bâtiments IGN) ?
import SunCalc from 'suncalc';
import contextUrl from './data/sun-context.json?url';

const DEG = 180 / Math.PI;
const EYE = 1.3; // hauteur des yeux d'une personne assise (m)
const OFFSET = 2.5; // distance de la terrasse à la façade (m)
const MAX_DIST = 400; // au-delà, on ignore les bâtiments (m)
const CELL = 50; // taille des cases de l'index spatial (m)
const SNAP_MAX = 40; // on ne déplace pas un point de plus de 40 m

/** Position du soleil au format « carte » : azimut depuis le nord (°), élévation (°). */
export function sunPosition(date, lat, lng) {
  const p = SunCalc.getPosition(date, lat, lng);
  return { azimuth: (p.azimuth * DEG + 180 + 360) % 360, altitude: p.altitude * DEG };
}

export async function loadSunModel(places) {
  const res = await fetch(contextUrl);
  if (!res.ok) throw new Error(`sun-context.json : HTTP ${res.status}`);
  const ctx = await res.json();

  const [lng0, lat0] = ctx.origin;
  const M_LAT = 110_540;
  const M_LNG = 111_320 * Math.cos(lat0 / DEG);
  const toXY = (lng, lat) => [(lng - lng0) * M_LNG, (lat - lat0) * M_LAT];
  const toLngLat = (x, y) => [lng0 + x / M_LNG, lat0 + y / M_LAT];

  // ---------- Bâtiments + index spatial ----------
  const buildings = ctx.buildings.map(([ground, top, ...rings]) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of rings)
      for (let i = 0; i < r.length; i += 2) {
        minX = Math.min(minX, r[i]); maxX = Math.max(maxX, r[i]);
        minY = Math.min(minY, r[i + 1]); maxY = Math.max(maxY, r[i + 1]);
      }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    return { ground, top, rings, minX, minY, maxX, maxY, cx, cy, r: Math.hypot(maxX - cx, maxY - cy) };
  });

  const grid = new Map();
  const key = (i, j) => `${i}:${j}`;
  buildings.forEach((b, idx) => {
    for (let i = Math.floor(b.minX / CELL); i <= Math.floor(b.maxX / CELL); i++)
      for (let j = Math.floor(b.minY / CELL); j <= Math.floor(b.maxY / CELL); j++) {
        const k = key(i, j);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(idx);
      }
  });

  function inside(b, x, y) {
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return false;
    let odd = false; // règle pair-impair : gère les cours intérieures
    for (const r of b.rings)
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const yi = r[i + 1], yj = r[j + 1];
        if (yi > y !== yj > y && x < ((r[j] - r[i]) * (y - yi)) / (yj - yi) + r[i]) odd = !odd;
      }
    return odd;
  }

  const buildingsAt = (x, y) =>
    (grid.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) ?? []).filter((i) => inside(buildings[i], x, y));

  // ---------- Placement de la terrasse ----------
  // OpenStreetMap met souvent le point au milieu du bâtiment : on le ramène sur le trottoir,
  // à 2,5 m de la façade la plus proche qui donne sur l'extérieur.
  function snap(x, y) {
    const containing = buildingsAt(x, y);
    if (!containing.length) return { x, y, moved: false, ignore: [] };
    const edges = [];
    for (const bi of containing)
      for (const r of buildings[bi].rings)
        for (let i = 0; i + 3 < r.length; i += 2) {
          const ax = r[i], ay = r[i + 1], bx = r[i + 2], by = r[i + 3];
          const dx = bx - ax, dy = by - ay;
          const len2 = dx * dx + dy * dy;
          if (len2 < 0.25) continue;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
          const qx = ax + t * dx, qy = ay + t * dy;
          const len = Math.sqrt(len2);
          edges.push({ qx, qy, nx: -dy / len, ny: dx / len, d: Math.hypot(x - qx, y - qy) });
        }
    edges.sort((a, b) => a.d - b.d);
    // Parmi les façades proches, on préfère celle qui donne sur l'espace le plus dégagé
    // (rue, place) plutôt que sur une cour intérieure.
    let best = null;
    for (const e of edges) {
      if (e.d > SNAP_MAX || (edges[0] && e.d > edges[0].d + 15)) break;
      for (const sgn of [1, -1]) {
        const nx = sgn * e.nx, ny = sgn * e.ny;
        const px = e.qx + nx * OFFSET;
        const py = e.qy + ny * OFFSET;
        if (buildingsAt(px, py).length) continue;
        let open = 0;
        while (open < 30 && !buildingsAt(px + nx * (open + 1), py + ny * (open + 1)).length) open++;
        const score = Math.min(open, 20) - 0.5 * e.d;
        if (!best || score > best.score) best = { x: px, y: py, score };
      }
    }
    if (best) return { x: best.x, y: best.y, moved: true, ignore: [] };
    // Aucune façade libre trouvée : on garde le point et on ignore son propre bâtiment.
    return { x, y, moved: false, ignore: containing, unsure: true };
  }

  // ---------- Terrasses ----------
  const spots = new Map();
  for (const p of places) {
    const [x0, y0] = toXY(p.lng, p.lat);
    const s = snap(x0, y0);
    const ignore = new Set(s.ignore);
    // sol : celui du bâtiment le plus proche
    let ground = ctx.groundAtOrigin, best = Infinity;
    const candidates = [];
    buildings.forEach((b, i) => {
      const d = Math.hypot(b.cx - s.x, b.cy - s.y) - b.r;
      if (d < best) { best = d; ground = b.ground; }
      if (d < MAX_DIST && !ignore.has(i)) candidates.push(b);
    });
    const [lng, lat] = toLngLat(s.x, s.y);
    spots.set(p.id, { x: s.x, y: s.y, z: ground + EYE, lng, lat, moved: s.moved, unsure: !!s.unsure, candidates });
  }

  // ---------- Tests ----------
  const horizonAt = (az) => {
    const a = ((az % 360) + 360) % 360;
    const i = Math.floor(a), f = a - i;
    return ctx.horizon[i] * (1 - f) + ctx.horizon[(i + 1) % 360] * f;
  };

  function blockedByBuilding(spot, ux, uy, tanAlt) {
    for (const b of spot.candidates) {
      const rise = b.top - spot.z;
      if (rise <= 0) continue;
      const vx = b.cx - spot.x, vy = b.cy - spot.y;
      const along = vx * ux + vy * uy;
      if (along < -b.r) continue; // derrière nous
      if (Math.abs(vx * uy - vy * ux) > b.r) continue; // à côté du rayon
      if (rise <= Math.max(0, along - b.r) * tanAlt) continue; // trop bas pour nous cacher
      for (const r of b.rings)
        for (let i = 0; i + 3 < r.length; i += 2) {
          const ax = r[i] - spot.x, ay = r[i + 1] - spot.y;
          const ex = r[i + 2] - r[i], ey = r[i + 3] - r[i + 1];
          const den = ux * ey - uy * ex;
          if (Math.abs(den) < 1e-9) continue;
          const t = (ax * ey - ay * ex) / den; // distance le long du rayon
          const s = (ax * uy - ay * ux) / den; // position sur l'arête
          if (t > 0.3 && s >= 0 && s <= 1 && rise > t * tanAlt) return true;
        }
    }
    return false;
  }

  /** 'sun' | 'shade' (bâtiment) | 'relief' (montagne) | 'night' */
  function statusFor(spot, pos) {
    if (pos.altitude <= 0) return 'night';
    if (pos.altitude <= horizonAt(pos.azimuth)) return 'relief';
    const a = pos.azimuth / DEG;
    return blockedByBuilding(spot, Math.sin(a), Math.cos(a), Math.tan(pos.altitude / DEG)) ? 'shade' : 'sun';
  }

  const pos = (date) => sunPosition(date, lat0, lng0);

  return {
    spot: (id) => spots.get(id),
    horizonAt,
    /** Statut de chaque lieu à cette heure. */
    statusAt(date) {
      const p = pos(date);
      const out = new Map();
      for (const [id, s] of spots) out.set(id, statusFor(s, p));
      return out;
    },
    /** Plages ensoleillées de la journée pour chaque lieu : Map id → [[début, fin], …] (Date). */
    dayIntervals(start, end, stepMin = 5) {
      const samples = [];
      for (let t = start.getTime(); t <= end.getTime(); t += stepMin * 60_000) samples.push([t, pos(new Date(t))]);
      const out = new Map();
      for (const [id, s] of spots) {
        const ranges = [];
        let from = null;
        for (const [t, p] of samples) {
          const sunny = statusFor(s, p) === 'sun';
          if (sunny && from == null) from = t;
          if (!sunny && from != null) { ranges.push([new Date(from), new Date(t)]); from = null; }
        }
        if (from != null) ranges.push([new Date(from), new Date(samples.at(-1)[0])]);
        out.set(id, ranges);
      }
      return out;
    },
  };
}
