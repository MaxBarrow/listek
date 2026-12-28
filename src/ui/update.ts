import * as app from '../app';
import { type AppUpdate, backend, errText } from '../backend';
import { $, h } from '../dom';
import { t } from '../i18n';
import { displayVersion, settings } from '../store';
import { toast } from './dialogs';

let busy = false;

function banner(update: AppUpdate): void {
  document.querySelector('.update-banner')?.remove();
  const version = displayVersion(update.version);
  const text = h('span', null, t('upd.available', { v: version }));
  const bar = h('div.update-progress', null, h('i'));
  const later = h('button.btn', { onclick: () => el.remove() }, t('upd.later'));
  const go = h(
    'button.btn.primary',
    {
      onclick: async () => {
        if (busy) return;
        busy = true;
        later.remove();
        go.remove();
        text.textContent = t('upd.downloading', { v: version });
        el.append(bar);
        try {
          await update.install((part) => ((bar.firstElementChild as HTMLElement).style.width = Math.round(part * 100) + '%'));
          bar.remove();
          text.textContent = t('upd.ready', { v: version });
          el.append(
            h(
              'button.btn.primary',
              {
                onclick: async () => {
                  // Stejné ošetření jako při zavření okna: nic rozepsaného se neztratí.
                  if (await app.beforeQuit()) await backend.restart();
                },
              },
              t('upd.restart'),
            ),
          );
        } catch (e) {
          el.remove();
          toast(t('upd.failed', { msg: errText(e) }), 'error');
        }
        busy = false;
      },
    },
    t('upd.install'),
  );
  const el = h('div.update-banner', { role: 'status' }, text, later, go);
  $('#overlays').append(el);
}

/** Zeptá se, jestli je k dispozici novější verze. Tichá varianta se při chybě neozve. */
export async function checkForUpdate(manual = false): Promise<void> {
  if (!backend.isDesktop || busy) return;
  try {
    const update = await backend.checkUpdate();
    if (update) banner(update);
    else if (manual) toast(t('upd.none'));
  } catch (e) {
    if (manual) toast(t('upd.check_failed', { msg: errText(e) }), 'error');
  }
}

export function initUpdates(): void {
  if (!backend.isDesktop) return;
  if (settings.autoUpdate) setTimeout(() => void checkForUpdate(), 4000);
}
