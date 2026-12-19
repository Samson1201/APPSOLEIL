// Accès à la base Supabase. Les clés viennent de .env (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) :
// la clé « anon » est publique par conception, la sécurité est assurée par supabase/schema.sql.
import { createClient } from '@supabase/supabase-js';

// on accepte aussi l'adresse de l'API REST (« …supabase.co/rest/v1/ ») : on garde la racine du projet
const url = (import.meta.env.VITE_SUPABASE_URL ?? '')
  .trim()
  .replace(/\/rest\/v1\/?$/, '')
  .replace(/\/+$/, '');
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

export const configured = Boolean(url && key);

const db = configured
  ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

export class ApiError extends Error {
  constructor(code, data = {}) {
    super(code);
    this.code = code;
    this.data = data;
  }
}

async function rpc(fn, args) {
  if (!db) throw new ApiError('NON_CONFIGURE');
  let res;
  try {
    res = await db.rpc(fn, args);
  } catch {
    throw new ApiError('RESEAU');
  }
  if (res.error) throw new ApiError(res.error.message?.includes('fetch') ? 'RESEAU' : 'SERVEUR', res.error);
  const data = res.data;
  if (data && data.ok === false) throw new ApiError(data.error, data);
  return data;
}

async function select(query) {
  if (!db) throw new ApiError('NON_CONFIGURE');
  let res;
  try {
    res = await query(db);
  } catch {
    throw new ApiError('RESEAU');
  }
  if (res.error) throw new ApiError('SERVEUR', res.error);
  return res.data;
}

const PLAN_COLUMNS = 'id,city_id,place_id,place_name,category,title,details,author_name,votes,created_at';

export const api = {
  register: (first, last, pin, city) =>
    rpc('register', { p_first: first, p_last: last, p_pin: pin, p_city: city }),
  login: (first, last, pin) => rpc('login', { p_first: first, p_last: last, p_pin: pin }),
  verifyPin: (token, pin) => rpc('verify_pin', { p_token: token, p_pin: pin }),
  me: (token) => rpc('me', { p_token: token }),
  logout: (token) => rpc('logout', { p_token: token }),
  setCity: (token, city) => rpc('set_city', { p_token: token, p_city: city }),
  createPlan: (token, plan) =>
    rpc('create_plan', {
      p_token: token,
      p_city: plan.city,
      p_category: plan.category,
      p_title: plan.title,
      p_details: plan.details,
      p_place_id: plan.placeId,
      p_place_name: plan.placeName,
    }),
  deletePlan: (token, id) => rpc('delete_plan', { p_token: token, p_plan: id }),
  toggleVote: (token, id) => rpc('toggle_vote', { p_token: token, p_plan: id }),
  myActivity: (token, city) => rpc('my_activity', { p_token: token, p_city: city }),
  cities: () => select((d) => d.from('cities').select('*').order('active', { ascending: false }).order('name')),
  plans: (city) =>
    select((d) =>
      d
        .from('plans')
        .select(PLAN_COLUMNS)
        .eq('city_id', city)
        .order('votes', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(300)
    ),
};

/** Message lisible pour une erreur de l'API. */
export function errorMessage(err) {
  const d = err?.data ?? {};
  switch (err?.code) {
    case 'IDENTIFIANTS':
      return d.remaining
        ? `Nom ou code incorrect. Encore ${d.remaining} essai${d.remaining > 1 ? 's' : ''} avant un blocage temporaire.`
        : 'Nom ou code incorrect.';
    case 'BLOQUE':
      return `Trop d’essais. Réessaie dans ${d.minutes} min.`;
    case 'NOM_PRIS':
      return 'Un compte existe déjà à ce nom. Connecte-toi, ou ajoute ton deuxième prénom pour te distinguer.';
    case 'NOM_INVALIDE':
      return 'Prénom ou nom invalide (lettres, espaces, tirets et apostrophes uniquement).';
    case 'CODE_INVALIDE':
      return 'Le code doit faire exactement 4 chiffres.';
    case 'VILLE_INVALIDE':
      return 'Cette ville n’est pas encore disponible.';
    case 'SESSION':
      return 'Ta session a expiré, reconnecte-toi.';
    case 'TROP_DE_PLANS':
      return 'Tu as déjà publié 10 plans en 24 h. Réessaie demain !';
    case 'TEXTE_INVALIDE':
      return 'Le titre doit faire entre 3 et 80 caractères, la description 500 maximum.';
    case 'RESEAU':
      return 'Connexion impossible. Vérifie ton réseau et réessaie.';
    case 'NON_CONFIGURE':
      return 'Les comptes ne sont pas encore activés sur ce site.';
    default:
      return 'Une erreur est survenue. Réessaie dans un instant.';
  }
}
