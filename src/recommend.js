// « J'ai envie de X, entre telle et telle heure » → meilleures terrasses au soleil.
import { parseHours, isOpenAt } from './hours.js';

const MIN = 60_000;
const STEP = 5; // minutes

// Adéquation lieu ↔ boisson : poids par type de lieu, et indices OSM qui confirment.
export const DRINKS = [
  { key: 'any', emoji: '✨', label: 'Peu importe', kinds: { cafe: 1, bar: 1, tea: 1, ice_cream: 1 } },
  { key: 'coffee', emoji: '☕', label: 'Café', kinds: { cafe: 1, tea: 0.8, bar: 0.7, ice_cream: 0.3 }, hints: ['coffee_shop'] },
  { key: 'tea', emoji: '🍵', label: 'Thé', kinds: { tea: 1, cafe: 0.7, bar: 0.3, ice_cream: 0.3 }, hints: ['tea', 'bubble_tea'] },
  { key: 'beer', emoji: '🍺', label: 'Bière', kinds: { bar: 1, cafe: 0.6 }, hints: ['beer'], alcohol: true },
  { key: 'wine', emoji: '🍷', label: 'Vin', kinds: { bar: 1, cafe: 0.6 }, hints: ['wine'], alcohol: true },
  { key: 'cocktail', emoji: '🍹', label: 'Cocktail', kinds: { bar: 1, cafe: 0.3 }, hints: ['cocktail'], alcohol: true },
  { key: 'icecream', emoji: '🍦', label: 'Glace', kinds: { ice_cream: 1, tea: 0.4, cafe: 0.3 }, hints: ['ice_cream'] },
  { key: 'soft', emoji: '🥤', label: 'Sans alcool', kinds: { cafe: 1, tea: 1, bar: 0.8, ice_cream: 0.7 }, hints: ['juice', 'smoothie', 'bubble_tea'] },
];

// Lieux plutôt « salon de thé / pâtisserie » : peu probable d'y trouver de l'alcool
const NO_ALCOHOL_HINTS = ['coffee_shop', 'tea', 'bubble_tea', 'cake', 'donut', 'pancake', 'ice_cream'];

export function drinkFit(place, drink) {
  const hints = place.hints ?? [];
  if (drink.hints?.some((h) => hints.includes(h))) return 1;
  if (drink.alcohol && place.kind !== 'bar' && hints.some((h) => NO_ALCOHOL_HINTS.includes(h))) return 0.15;
  return drink.kinds[place.kind] ?? 0;
}

const hoursCache = new Map();
const weekOf = (p) => {
  if (!hoursCache.has(p.hours)) hoursCache.set(p.hours, parseHours(p.hours));
  return hoursCache.get(p.hours);
};

/**
 * Classe les lieux pour un créneau.
 * @returns liste triée de { place, score, sunMin, totalMin, ranges, firstSun, open, fit }
 *   open : 'open' | 'partial' | 'unknown'
 */
export function recommend({ places, model, drink, start, end }) {
  const totalMin = Math.round((end - start) / MIN);
  const iv = model.dayIntervals(start, end, STEP);
  const results = [];

  for (const p of places) {
    if (p.terrace === false) continue; // pas de terrasse : inutile
    const fit = drinkFit(p, drink);
    if (fit <= 0) continue;

    const week = weekOf(p);
    const ranges = iv.get(p.id) ?? [];
    let openSamples = 0;
    let samples = 0;
    let sunOpen = 0;
    let firstSun = null;
    for (let t = start.getTime(); t < end.getTime(); t += STEP * MIN) {
      const d = new Date(t);
      const open = week ? isOpenAt(week, d) : true;
      const sunny = ranges.some(([a, b]) => t >= a && t < b);
      samples++;
      if (open) openSamples++;
      if (open && sunny) {
        sunOpen += STEP;
        firstSun ??= d;
      }
    }
    if (week && openSamples === 0) continue; // fermé sur tout le créneau
    const sunMin = Math.min(sunOpen, totalMin);
    if (sunMin < Math.min(10, totalMin)) continue; // pas (ou presque pas) de soleil

    const open = !week ? 'unknown' : openSamples >= samples * 0.95 ? 'open' : 'partial';
    const score =
      sunMin *
      fit *
      (p.terrace === true ? 1 : 0.8) * // terrasse confirmée > terrasse probable
      (open === 'unknown' ? 0.85 : 1);
    results.push({ place: p, score, sunMin, totalMin, ranges, firstSun, open, fit });
  }

  return results.sort((a, b) => b.score - a.score || a.firstSun - b.firstSun);
}

/**
 * Meilleur moment de la journée pour cette boisson (quand aucun lieu ne convient) :
 * le créneau de 30 min où le plus de lieux adaptés sont au soleil.
 */
export function bestMoment({ places, dayIntervals, drink, sunrise, sunset }) {
  let best = null;
  for (let t = sunrise.getTime(); t + 30 * MIN <= sunset.getTime(); t += 15 * MIN) {
    const mid = t + 15 * MIN;
    let n = 0;
    for (const p of places) {
      if (p.terrace === false || drinkFit(p, drink) <= 0) continue;
      if ((dayIntervals.get(p.id) ?? []).some(([a, b]) => mid >= a && mid < b)) n++;
    }
    if (n > 0 && (!best || n > best.count)) best = { at: new Date(t), count: n };
  }
  return best;
}
