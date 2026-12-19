// Télécharge les cafés, bars, pubs, salons de thé et glaciers de Chambéry centre
// depuis OpenStreetMap (API Overpass) et les écrit dans src/data/places.json.
// Usage : npm run places
// Les corrections manuelles vont dans src/data/overrides.json (jamais écrasé).
import { writeFile } from 'node:fs/promises';

// Zone : Chambéry centre (sud, ouest, nord, est)
const BBOX = '45.558,5.905,45.575,5.935';

const QUERY = `[out:json][timeout:25];
(
  nwr["amenity"~"^(cafe|bar|pub|ice_cream)$"](${BBOX});
  nwr["shop"="tea"](${BBOX});
  nwr["amenity"="fast_food"]["cuisine"~"tea"](${BBOX});
);
out center tags;`;

const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const OUT = new URL('../src/data/places.json', import.meta.url);

async function fetchOverpass() {
  let wait = 3000;
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = SERVERS[attempt % SERVERS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'terrace-map-script/1.0',
        },
        body: new URLSearchParams({ data: QUERY }),
      });
      if (res.ok) return await res.json();
      console.warn(`${url} → ${res.status}, nouvel essai dans ${wait / 1000}s`);
    } catch (err) {
      console.warn(`${url} → ${err.message}, nouvel essai dans ${wait / 1000}s`);
    }
    await new Promise((r) => setTimeout(r, wait));
    wait *= 2;
  }
  throw new Error('Overpass injoignable, réessayez plus tard.');
}

function kindOf(tags) {
  const mainCuisine = (tags.cuisine ?? '').split(';')[0].trim();
  if (
    tags.shop === 'tea' ||
    mainCuisine === 'tea' ||
    mainCuisine === 'bubble_tea' ||
    /(^|\s)(thés?|tea)(\s|$)/i.test(tags.name ?? '')
  )
    return 'tea';
  if (tags.amenity === 'pub' || tags.amenity === 'bar') return 'bar';
  if (tags.amenity === 'ice_cream') return 'ice_cream';
  return 'cafe';
}

function terraceOf(tags) {
  if (tags.outdoor_seating === 'yes') return true;
  if (tags.outdoor_seating === 'no') return false;
  return null; // inconnu
}

// Indices sur ce qu'on peut boire (rares dans OSM, mais utiles quand ils existent)
function drinkHints(t) {
  const out = new Set((t.cuisine ?? '').split(';').map((c) => c.trim()).filter(Boolean));
  for (const [k, v] of Object.entries(t)) {
    if (k.startsWith('drink:') && v !== 'no') out.add(k.slice(6)); // drink:beer=yes → beer
  }
  if (t.brewery || t.microbrewery === 'yes') out.add('beer');
  if (t.cocktails === 'yes') out.add('cocktail');
  return [...out];
}

const data = await fetchOverpass();
const places = data.elements
  .filter((e) => e.tags?.name)
  .map((e) => {
    const t = e.tags;
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    const address = t['addr:street']
      ? [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ')
      : '';
    return {
      id: `${e.type}/${e.id}`,
      name: t.name,
      kind: kindOf(t),
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      terrace: terraceOf(t),
      ...(address && { address }),
      ...(t.opening_hours && { hours: t.opening_hours }),
      ...(drinkHints(t).length && { hints: drinkHints(t) }),
      ...((t.website || t['contact:website']) && { website: t.website || t['contact:website'] }),
    };
  })
  .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

await writeFile(OUT, JSON.stringify(places, null, 2) + '\n');
const count = (k) => places.filter((p) => p.kind === k).length;
console.log(
  `${places.length} lieux écrits dans src/data/places.json ` +
    `(cafés ${count('cafe')}, bars ${count('bar')}, thé ${count('tea')}, glaciers ${count('ice_cream')}, ` +
    `terrasse connue ${places.filter((p) => p.terrace).length})`
);
