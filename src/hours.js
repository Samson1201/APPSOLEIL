// Lecture tolérante des horaires OpenStreetMap (opening_hours) les plus courants :
//   « Mo-Sa 07:30-19:00; Su off », « Tu, Th 16:00-24:00 », « Mo-Th 10:30-23:30, Fr 10:30-00:30 »,
//   « 08:00-19:00 », « Jan-Dec: Mo-Sa 08:00-18:00 », plages après minuit…
// Renvoie null si le format n'est pas reconnu (on dira alors « horaires inconnus »).

const DAY = { Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6, Su: 0 }; // numérotation de Date.getDay()
const DAY_RE = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)';
const DAYS_RE = `${DAY_RE}(?:\\s*-\\s*${DAY_RE})?(?:\\s*,\\s*${DAY_RE}(?:\\s*-\\s*${DAY_RE})?)*`;
const TIME_RE = '\\d{1,2}:\\d{2}\\s*-\\s*\\d{1,2}:\\d{2}';
const TIMES_RE = `${TIME_RE}(?:\\s*,\\s*${TIME_RE})*`;
const RULE = new RegExp(`^(${DAYS_RE})?\\s*(${TIMES_RE}|off|closed)$`);

const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

function parseDays(text) {
  if (!text) return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set();
  for (const part of text.split(',').map((s) => s.trim())) {
    const [a, b] = part.split('-').map((s) => s.trim());
    if (!(a in DAY)) continue; // PH (jours fériés), SH (vacances scolaires) : ignorés
    if (!b) {
      out.add(DAY[a]);
      continue;
    }
    if (!(b in DAY)) continue;
    // plage de jours, éventuellement « à cheval » sur le week-end (ex. Th-We)
    const order = [1, 2, 3, 4, 5, 6, 0];
    let i = order.indexOf(DAY[a]);
    const end = order.indexOf(DAY[b]);
    for (let n = 0; n < 7; n++) {
      out.add(order[i]);
      if (i === end) break;
      i = (i + 1) % 7;
    }
  }
  return [...out];
}

function parseTimes(text) {
  if (text === 'off' || text === 'closed') return [];
  return text.split(',').map((r) => {
    const [a, b] = r.split('-').map((s) => toMin(s.trim()));
    return [a, b <= a ? b + 1440 : b]; // fin ≤ début : on ferme après minuit
  });
}

/** Horaires → semaine : tableau de 7 jours (0 = dimanche), chacun une liste de [début, fin] en minutes. */
export function parseHours(raw) {
  if (!raw) return null;
  let text = raw.trim().replace(/^"|"$/g, '');
  text = text.replace(/^Jan\s*-\s*Dec\s*:\s*/i, ''); // « toute l'année »
  // « Mo-Th 10:30-23:30, Fr,Sa 09:00-24:00 » : une virgule juste après une heure sépare deux règles
  text = text.replace(/(\d)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)\b)/g, '$1;');
  if (text === '24/7') return Array.from({ length: 7 }, () => [[0, 1440]]);

  const week = Array.from({ length: 7 }, () => null);
  let understood = 0;
  for (const rule of text.split(';').map((s) => s.trim()).filter(Boolean)) {
    const m = rule.match(RULE);
    if (!m) return null; // format inconnu : on ne devine pas
    const days = parseDays(m[1]);
    if (m[1] && days.length === 0) continue; // règle uniquement pour PH / SH
    const times = parseTimes(m[2]);
    for (const d of days) week[d] = times; // une règle plus loin remplace la précédente
    understood++;
  }
  if (!understood) return null;
  return week.map((d) => d ?? []); // jour non mentionné : fermé
}

/** Le lieu est-il ouvert à cet instant ? */
export function isOpenAt(week, date) {
  const day = date.getDay();
  const min = date.getHours() * 60 + date.getMinutes();
  if (week[day].some(([a, b]) => min >= a && min < b)) return true;
  const prev = (day + 6) % 7; // plage de la veille qui déborde après minuit
  return week[prev].some(([, b]) => b > 1440 && min + 1440 < b);
}
