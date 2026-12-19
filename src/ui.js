// Petits outils d'interface partagés : création d'éléments, fenêtre modale, message éphémère.

export const $ = (id) => document.getElementById(id);

/** el('div', { className: 'x' }, enfant1, 'texte'…) — le texte est toujours inséré comme texte, jamais comme HTML. */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}

export const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

let modalCount = 0;

/**
 * Fenêtre modale : panneau qui remonte du bas sur mobile, boîte centrée sur ordinateur.
 * @returns {{ close: () => void, dialog: HTMLElement }}
 */
export function openModal({ title, body, onClose, className = '' }) {
  const titleId = `modal-title-${++modalCount}`;
  const backdrop = el('div', { className: 'modal-backdrop' });
  const closeBtn = el('button', { type: 'button', className: 'icon-btn modal-close', textContent: '✕' });
  closeBtn.setAttribute('aria-label', 'Fermer');
  const dialog = el(
    'div',
    { className: `modal ${className}` },
    el('div', { className: 'modal-head' }, el('h2', { id: titleId, textContent: title }), closeBtn),
    el('div', { className: 'modal-body' }, body)
  );
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', titleId);

  const previous = document.activeElement;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    backdrop.classList.remove('is-open');
    dialog.classList.remove('is-open');
    setTimeout(() => {
      backdrop.remove();
      dialog.remove();
    }, 260);
    previous?.focus?.({ preventScroll: true });
    onClose?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  }
  backdrop.addEventListener('click', close);
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);

  document.body.append(backdrop, dialog);
  requestAnimationFrame(() => {
    backdrop.classList.add('is-open');
    dialog.classList.add('is-open');
    dialog.querySelector('[autofocus]')?.focus({ preventScroll: true });
  });
  return { close, dialog };
}

let toastTimer = 0;
export function toast(message) {
  let node = document.querySelector('.toast');
  if (!node) {
    node = el('div', { className: 'toast' });
    node.setAttribute('role', 'status');
    document.body.append(node);
  }
  node.textContent = message;
  node.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('is-on'), 2800);
}

/** « il y a 5 min », « il y a 2 j »… */
export function timeAgo(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `il y a ${Math.floor(s / 86400)} j`;
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

export const initials = (u) => `${u.first_name?.[0] ?? ''}${u.last_name?.[0] ?? ''}`.toUpperCase();
