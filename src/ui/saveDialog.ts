import { backend } from '../backend';
import { h, icon } from '../dom';
import { t } from '../i18n';
import { basename, dirname, extname, join, type Kind, kindOf } from '../paths';
import { settings } from '../store';
import { confirmDialog, modal, popupMenu, toast } from './dialogs';

const DEFAULT_EXT: Record<Kind, string> = { md: 'md', txt: 'txt' };

/**
 * Okno „Uložit jako“. Přepnutí typu rovnou změní příponu v názvu, pokud je to
 * jedna z výchozích (.md / .txt); vlastní příponu napsanou uživatelem nechává být.
 */
export async function askSavePath(init: {
  name: string;
  kind: Kind;
  dir: string | null;
  current?: string | null;
  /** Výchozí stav volby „přesunout“ (má smysl jen u dokumentu, který už soubor má). */
  moveDefault?: boolean;
}): Promise<{ path: string; move: boolean } | null> {
  const home = await backend.homeDir();
  let dir = init.dir;
  if (!dir && home) {
    const docs = join(home, 'Documents');
    dir = (await backend.isDir(docs)) ? docs : home;
  }
  if (!dir) dir = '/';
  let name = init.name;
  let kind = init.kind;
  let move = !!init.moveDefault;

  for (;;) {
    const input = h('input.input', { type: 'text', value: name, spellcheck: false }) as HTMLInputElement;
    const seg = h('div.segmented.save-kind');
    const folder = h('span.save-folder-path');

    const paintKind = () => {
      seg.replaceChildren(
        ...(['md', 'txt'] as Kind[]).map((k) =>
          h(
            'button' + (kind === k ? '.active' : ''),
            { type: 'button', onclick: () => setKind(k) },
            `${t('kind.' + k)} (.${DEFAULT_EXT[k]})`,
          ),
        ),
      );
    };
    const setKind = (k: Kind) => {
      kind = k;
      const value = input.value.trim();
      const ext = extname(value);
      if (!ext) input.value = value.replace(/\.$/, '') + '.' + DEFAULT_EXT[k];
      else if (Object.values(DEFAULT_EXT).includes(ext)) input.value = value.slice(0, value.length - ext.length) + DEFAULT_EXT[k];
      // Vlastní přípona zůstává; typ se pak řídí jí.
      else kind = kindOf(value);
      paintKind();
      input.focus();
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    };
    const paintFolder = () => {
      const shown = home && dir!.startsWith(home) ? '~' + dir!.slice(home.length) : dir!;
      folder.textContent = shown;
      folder.title = dir!;
    };
    const chooseFolder = async () => {
      const picked = await backend.pickFolder(dir);
      if (picked) {
        dir = picked;
        paintFolder();
      }
    };
    const folderButton = h(
      'button.btn',
      {
        type: 'button',
        onclick: () => {
          const recent = [settings.root, ...settings.recentFolders].filter((p, i, a): p is string => !!p && p !== dir && a.indexOf(p) === i);
          if (!recent.length) return void chooseFolder();
          popupMenu(
            [
              ...recent.slice(0, 6).map((p) => ({
                label: basename(p),
                hint: dirname(p),
                run: () => {
                  dir = p;
                  paintFolder();
                },
              })),
              {},
              { label: t('dlg.saveas.other_folder'), run: () => void chooseFolder() },
            ],
            folderButton,
          );
        },
      },
      t('dlg.saveas.change'),
    );
    // Ručně napsaná přípona přepne i volbu typu.
    input.oninput = () => {
      if (!extname(input.value)) return;
      const k = kindOf(input.value);
      if (k !== kind) {
        kind = k;
        paintKind();
      }
    };
    paintKind();
    paintFolder();

    const result = await modal({
      title: t('dlg.saveas.title'),
      wide: true,
      body: h(
        'div.save-form',
        null,
        h('label.field', null, h('span', null, t('dlg.saveas.name')), input),
        h('div.field', null, h('span', null, t('dlg.saveas.type')), seg),
        h('div.field', null, h('span', null, t('dlg.saveas.folder')), h('div.save-folder', null, icon('folder', 16), folder, folderButton)),
        init.current
          ? h(
              'label.save-move',
              null,
              h('input', { type: 'checkbox', checked: move, onchange: (e: Event) => (move = (e.target as HTMLInputElement).checked) }),
              h('span', null, t('dlg.saveas.move'), h('small', null, t('dlg.saveas.move.sub'))),
            )
          : null,
      ),
      buttons: [
        { label: t('dlg.cancel'), value: 'cancel' },
        { label: t('dlg.save'), value: 'ok', kind: 'primary' },
      ],
      onOpen: () => {
        input.focus();
        const dot = input.value.lastIndexOf('.');
        input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
      },
    });
    if (result !== 'ok') return null;

    name = input.value.trim();
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..') {
      toast(t(name ? 'toast.invalid_name' : 'toast.name_required'), 'error');
      continue;
    }
    if (!extname(name)) name = name.replace(/\.$/, '') + '.' + DEFAULT_EXT[kind];
    const path = join(dir, name);
    if (path !== init.current && (await backend.stat(path)) != null) {
      const replace = await confirmDialog(t('dlg.replace.title'), t('dlg.replace.text', { name }), t('dlg.replace'), true);
      if (!replace) continue;
    }
    return { path, move: move && !!init.current && path !== init.current };
  }
}
