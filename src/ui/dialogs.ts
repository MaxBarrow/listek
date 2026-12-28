import { $, h } from '../dom';
import { t } from '../i18n';

export interface Button {
  label: string;
  value: string;
  kind?: 'primary' | 'danger' | 'plain';
}

let closeCurrent: (() => void) | null = null;

/** Obecné modální okno. Vrací hodnotu stisknutého tlačítka, nebo null při zrušení (Esc, klepnutí vedle). */
export function modal(opts: {
  title: string;
  body?: Node | string;
  buttons: Button[];
  wide?: boolean;
  onOpen?: (root: HTMLElement) => void;
}): Promise<string | null> {
  closeCurrent?.();
  return new Promise((resolve) => {
    const prevFocus = document.activeElement as HTMLElement | null;
    const finish = (value: string | null) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      closeCurrent = null;
      prevFocus?.focus?.();
      resolve(value);
    };
    const primary = opts.buttons.find((b) => b.kind === 'primary' || b.kind === 'danger');
    const onKey = (e: KeyboardEvent) => {
      // Otevřená rozbalovací nabídka si klávesy obslouží sama.
      if (document.querySelector('.popup')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === 'Enter' && primary && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        finish(primary.value);
      } else if (e.key !== 'Tab') {
        e.stopPropagation();
      }
    };
    const box = h(
      'div.modal' + (opts.wide ? '.wide' : ''),
      { role: 'dialog', 'aria-modal': 'true' },
      h('h2', null, opts.title),
      opts.body ? h('div.modal-body', null, opts.body) : null,
      h(
        'div.modal-buttons',
        null,
        ...opts.buttons.map((b) => h(`button.btn.${b.kind ?? 'plain'}`, { onclick: () => finish(b.value) }, b.label)),
      ),
    );
    const back = h('div.backdrop', { onmousedown: (e: MouseEvent) => e.target === back && finish(null) }, box);
    $('#overlays').append(back);
    document.addEventListener('keydown', onKey, true);
    closeCurrent = () => finish(null);
    opts.onOpen?.(box);
    if (!box.contains(document.activeElement)) {
      (box.querySelector('.btn.primary, .btn.danger') as HTMLElement | null)?.focus();
    }
  });
}

export async function confirmDialog(title: string, text: string, okLabel: string, danger = false): Promise<boolean> {
  const r = await modal({
    title,
    body: text,
    buttons: [
      { label: t('dlg.cancel'), value: 'cancel' },
      { label: okLabel, value: 'ok', kind: danger ? 'danger' : 'primary' },
    ],
  });
  return r === 'ok';
}

export async function promptDialog(title: string, label: string, value = '', okLabel = t('dlg.ok')): Promise<string | null> {
  const input = h('input.input', { type: 'text', value, spellcheck: false }) as HTMLInputElement;
  const r = await modal({
    title,
    body: h('label.field', null, h('span', null, label), input),
    buttons: [
      { label: t('dlg.cancel'), value: 'cancel' },
      { label: okLabel, value: 'ok', kind: 'primary' },
    ],
    onOpen: () => {
      input.focus();
      const dot = value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : value.length);
    },
  });
  return r === 'ok' ? input.value.trim() || null : null;
}

let toastTimer = 0;
export function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  document.querySelector('.toast')?.remove();
  const el = h(`div.toast.${kind}`, { role: 'status' }, text);
  $('#overlays').append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), kind === 'error' ? 5000 : 2200);
}

export interface MenuItem {
  label?: string;
  icon?: HTMLElement;
  hint?: string;
  danger?: boolean;
  checked?: boolean;
  run?: () => void;
}

/** Kontextová / rozbalovací nabídka. Položka bez `label` je oddělovač. */
export function popupMenu(items: MenuItem[], at: { x: number; y: number } | HTMLElement): void {
  document.querySelector('.popup')?.remove();
  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
  };
  const onDown = (e: MouseEvent) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    const btns = Array.from(menu.querySelectorAll('button')) as HTMLElement[];
    const i = btns.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') btns[(i + 1) % btns.length]?.focus();
    else if (e.key === 'ArrowUp') btns[(i - 1 + btns.length) % btns.length]?.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const menu = h(
    'div.popup',
    { role: 'menu' },
    ...items.map((it) =>
      it.label
        ? h(
            'button.popup-item' + (it.danger ? '.danger' : ''),
            {
              role: 'menuitem',
              onclick: () => {
                close();
                it.run?.();
              },
            },
            h('span.popup-check', null, it.checked ? '✓' : ''),
            h('span.popup-label', null, it.label),
            it.hint ? h('span.popup-hint', null, it.hint) : null,
          )
        : h('div.popup-sep'),
    ),
  );
  $('#overlays').append(menu);
  let x: number, y: number;
  if (at instanceof HTMLElement) {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 4;
    menu.style.minWidth = Math.max(190, r.width) + 'px';
  } else ({ x, y } = at);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  // Klávesy fungují hned; klepnutí mimo se hlídá až po doběhnutí toho, které nabídku otevřelo.
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', close);
  });
}
