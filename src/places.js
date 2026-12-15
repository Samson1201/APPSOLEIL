import base from './data/places.json';
import overrides from './data/overrides.json';

export const KINDS = {
  cafe: { label: 'Café', plural: 'Cafés', color: '#b45309' },
  bar: { label: 'Bar', plural: 'Bars', color: '#7c3aed' },
  tea: { label: 'Salon de thé', plural: 'Salons de thé', color: '#059669' },
  ice_cream: { label: 'Glacier', plural: 'Glaciers', color: '#db2777' },
};

/** Lieux d'OpenStreetMap + corrections manuelles, triés par nom. */
export function loadPlaces() {
  const hidden = new Set(overrides.masques ?? []);
  const edits = overrides.modifications ?? {};
  return [...base, ...(overrides.ajouts ?? [])]
    .filter((p) => !hidden.has(p.id))
    .map((p) => ({ ...p, ...edits[p.id] }))
    .filter((p) => KINDS[p.kind] && Number.isFinite(p.lat) && Number.isFinite(p.lng))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Minuscules, sans accents : « Café » et « cafe » se trouvent pareil. */
export const normalize = (s = '') =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
