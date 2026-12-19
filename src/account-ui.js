// Compte : bouton profil, connexion / inscription, code à 4 chiffres, profil et ville préférée.
import { session } from './session.js';
import { errorMessage } from './api.js';
import { $, el, initials, openModal, toast } from './ui.js';

const PIN_RE = /^\d{4}$/;

function field(label, input, hint) {
  return el('label', { className: 'field' }, el('span', { className: 'field-name', textContent: label }), input, hint && el('span', { className: 'field-help', textContent: hint }));
}

function pinInput(props = {}) {
  const input = el('input', {
    type: 'password',
    inputMode: 'numeric',
    pattern: '[0-9]*',
    maxLength: 4,
    autocomplete: 'off',
    className: 'pin-input',
    placeholder: '••••',
    ...props,
  });
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 4);
    if (digits !== input.value) input.value = digits;
  });
  return input;
}

function cityOptions(select, selected) {
  select.replaceChildren(
    ...session.cities.map((c) => {
      const o = el('option', { value: c.id, textContent: c.active ? c.name : `${c.name} (bientôt)` });
      o.disabled = !c.active;
      o.selected = c.id === selected;
      return o;
    })
  );
}

function submitButton(label) {
  return el('button', { type: 'submit', className: 'cta', textContent: label });
}

async function withBusy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '…';
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

export function initAccount({ onShowMyPlans } = {}) {
  const btn = $('profile-btn');

  function renderButton() {
    const u = session.user;
    btn.replaceChildren(
      u
        ? el('span', { className: 'avatar', textContent: initials(u) })
        : el('span', { className: 'avatar avatar-empty', textContent: '👤' })
    );
    btn.setAttribute('aria-label', u ? `Profil de ${u.first_name}` : 'Se connecter');
  }
  session.subscribe(renderButton);
  renderButton();

  btn.addEventListener('click', async () => {
    if (!session.configured) {
      toast(errorMessage({ code: 'NON_CONFIGURE' }));
      return;
    }
    if (!session.user) {
      openAuth();
      return;
    }
    if (await askPin()) openProfile();
  });

  // ---------- Connexion / inscription ----------
  /** Ouvre la connexion. Résout true si l'utilisateur est connecté à la fermeture. */
  function openAuth({ mode = 'login', reason } = {}) {
    if (!session.configured) {
      toast(errorMessage({ code: 'NON_CONFIGURE' }));
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let current = mode;
      const first = el('input', { type: 'text', autocomplete: 'given-name', autocapitalize: 'words', maxLength: 40, required: true });
      first.setAttribute('autofocus', '');
      const last = el('input', { type: 'text', autocomplete: 'family-name', autocapitalize: 'words', maxLength: 40, required: true });
      const pin = pinInput();
      const pin2 = pinInput();
      const city = el('select');
      cityOptions(city, session.city.id);
      const error = el('p', { className: 'form-error' });
      error.setAttribute('aria-live', 'polite');
      const submit = submitButton('');

      const tabLogin = el('button', { type: 'button', className: 'tab', textContent: 'Connexion' });
      const tabRegister = el('button', { type: 'button', className: 'tab', textContent: 'Créer un compte' });
      const registerOnly = el(
        'div',
        { className: 'register-only' },
        field('Confirme ton code', pin2),
        field('Ta ville', city, 'Tu pourras la changer dans ton profil.')
      );
      const form = el(
        'form',
        { className: 'form', noValidate: true },
        reason && el('p', { className: 'form-note', textContent: reason }),
        el('div', { className: 'tabs' }, tabLogin, tabRegister),
        field('Prénom', first),
        field('Nom', last),
        field('Code à 4 chiffres', pin, 'Retiens-le bien : il ne peut pas être récupéré.'),
        registerOnly,
        error,
        submit
      );

      function setMode(m) {
        current = m;
        tabLogin.classList.toggle('is-on', m === 'login');
        tabRegister.classList.toggle('is-on', m === 'register');
        registerOnly.hidden = m !== 'register';
        submit.textContent = m === 'login' ? 'Se connecter' : 'Créer mon compte';
        error.textContent = '';
      }
      tabLogin.addEventListener('click', () => setMode('login'));
      tabRegister.addEventListener('click', () => setMode('register'));
      setMode(mode);

      let done = false;
      const modal = openModal({ title: 'Mon compte', body: form, onClose: () => resolve(done) });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        error.textContent = '';
        const f = first.value.trim();
        const l = last.value.trim();
        if (!f || !l) return (error.textContent = 'Indique ton prénom et ton nom.');
        if (!PIN_RE.test(pin.value)) return (error.textContent = 'Le code doit faire exactement 4 chiffres.');
        if (current === 'register' && pin.value !== pin2.value) return (error.textContent = 'Les deux codes ne correspondent pas.');
        try {
          const user = await withBusy(submit, () =>
            current === 'login' ? session.login(f, l, pin.value) : session.register(f, l, pin.value, city.value)
          );
          done = true;
          modal.close();
          toast(current === 'login' ? `Content de te revoir, ${user.first_name}\u00a0!` : `Bienvenue ${user.first_name}\u00a0!`);
        } catch (err) {
          if (err.code === 'NOM_PRIS') setMode('login'); // (efface le message : on l'affiche après)
          error.textContent = errorMessage(err);
          pin.value = '';
          pin2.value = '';
        }
      });
    });
  }

  // ---------- Code à 4 chiffres (ouverture du profil) ----------
  function askPin() {
    return new Promise((resolve) => {
      const input = pinInput({ className: 'pin-input pin-big' });
      input.setAttribute('autofocus', '');
      input.setAttribute('aria-label', 'Code à 4 chiffres');
      const error = el('p', { className: 'form-error' });
      error.setAttribute('aria-live', 'polite');
      const submit = submitButton('Valider');
      const form = el(
        'form',
        { className: 'form pin-form', noValidate: true },
        el('p', { className: 'form-note', textContent: `${session.user.first_name}, entre ton code pour ouvrir ton profil.` }),
        input,
        error,
        submit
      );
      let ok = false;
      const modal = openModal({ title: 'Ton code', body: form, className: 'modal-small', onClose: () => resolve(ok) });

      async function check() {
        if (!PIN_RE.test(input.value)) return;
        error.textContent = '';
        try {
          await withBusy(submit, () => session.verifyPin(input.value));
          ok = true;
          modal.close();
        } catch (err) {
          error.textContent = errorMessage(err);
          input.value = '';
          form.classList.remove('shake');
          void form.offsetWidth; // relance l'animation
          form.classList.add('shake');
          if (err.code === 'SESSION') modal.close();
        }
      }
      input.addEventListener('input', () => input.value.length === 4 && check());
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        check();
      });
    });
  }

  // ---------- Profil ----------
  function openProfile() {
    const u = session.user;
    const city = el('select');
    cityOptions(city, session.city.id);
    const since = new Date(u.created_at).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const myPlans = el('button', { type: 'button', className: 'row-btn', textContent: 'Mes bons plans →' });
    const logout = el('button', { type: 'button', className: 'cta cta-ghost', textContent: 'Se déconnecter' });
    const body = el(
      'div',
      { className: 'profile' },
      el(
        'div',
        { className: 'profile-id' },
        el('span', { className: 'avatar avatar-big', textContent: initials(u) }),
        el(
          'div',
          {},
          el('strong', { textContent: `${u.first_name} ${u.last_name}` }),
          el('span', { className: 'muted', textContent: `Membre depuis ${since}` })
        )
      ),
      field('Ville préférée', city, 'Les bons plans et la carte s’affichent pour cette ville.'),
      myPlans,
      logout
    );
    const modal = openModal({ title: 'Mon profil', body });

    city.addEventListener('change', async () => {
      try {
        await session.setCity(city.value);
        toast(`Ville préférée : ${session.city.name}`);
      } catch (err) {
        toast(errorMessage(err));
        if (err.code === 'SESSION') {
          session.forget();
          modal.close();
        }
        cityOptions(city, session.city.id);
      }
    });
    myPlans.addEventListener('click', () => {
      modal.close();
      onShowMyPlans?.();
    });
    logout.addEventListener('click', () => {
      session.logout();
      modal.close();
      toast('Tu es déconnecté.');
    });
  }

  return { openAuth };
}
