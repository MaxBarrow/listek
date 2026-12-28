import * as app from '../app';
import { backend } from '../backend';
import { type Command, commands, commandTitle, run, uiActions } from '../commands';
import { $, h, icon } from '../dom';
import { languages, t } from '../i18n';
import { basename, dirname, kindOf } from '../paths';
import { appVersion, emit, keyLabel, saveSettings, settings } from '../store';
import { modal, popupMenu } from './dialogs';

interface Item {
  title: string;
  sub?: string;
  icon: string;
  hint?: string;
  score: number;
  run: () => void;
}

/** Jednoduché přibližné hledání: písmena dotazu musí jít po sobě; souvislé shody a začátky slov mají přednost. */
function fuzzy(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  const direct = s.indexOf(q);
  if (direct >= 0) return 1000 - direct - (s.length - q.length) * 0.1;
  let score = 0;
  let last = -1;
  let from = 0;
  for (const ch of q) {
    const i = s.indexOf(ch, from);
    if (i < 0) return 0;
    score += i === last + 1 ? 8 : 1;
    if (i === 0 || /[\s/\\._-]/.test(s[i - 1])) score += 5;
    last = i;
    from = i + 1;
  }
  return score - s.length * 0.05;
}

const strip = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function openPalette(): void {
  if (document.querySelector('.palette')) return;
  let files: string[] = [];
  let items: Item[] = [];
  let index = 0;

  const input = h('input.palette-input', { type: 'text', placeholder: t('palette.placeholder'), spellcheck: false }) as HTMLInputElement;
  const list = h('div.palette-list');
  const box = h('div.palette', { role: 'dialog' }, h('div.palette-head', null, icon('search', 17), input), list);
  const back = h('div.backdrop.top', { onmousedown: (e: MouseEvent) => e.target === back && close() }, box);

  const close = () => back.remove();
  const choose = (item: Item) => {
    close();
    item.run();
  };

  const fileItem = (path: string, score: number): Item => ({
    title: basename(path),
    sub: settings.root && path.startsWith(settings.root) ? dirname(path).slice(settings.root.length + 1) : dirname(path),
    icon: kindOf(path) === 'md' ? 'md' : 'txt',
    score,
    run: () => void app.openPath(path),
  });
  const cmdItem = (c: Command, score: number): Item => ({
    title: commandTitle(c),
    icon: 'command',
    hint: c.keys ? keyLabel(c.keys) : undefined,
    score,
    run: () => run(c.id),
  });

  const compute = () => {
    const q = strip(input.value.trim());
    const usable = commands.filter((c) => c.id !== 'palette' && (!c.needsDoc || app.active()));
    if (!q) {
      const recent = settings.recentFiles.filter((p) => p !== app.active()?.path).slice(0, 7);
      items = [...recent.map((p) => fileItem(p, 1)), ...usable.map((c) => cmdItem(c, 1))];
    } else {
      const f = files
        .map((p) => {
          const name = fuzzy(q, strip(basename(p)));
          const full = fuzzy(q, strip(p)) * 0.5;
          return fileItem(p, Math.max(name, full));
        })
        .filter((x) => x.score > 0);
      const c = usable.map((cmd) => cmdItem(cmd, fuzzy(q, strip(commandTitle(cmd))) * 0.9)).filter((x) => x.score > 0);
      items = [...f, ...c].sort((a, b) => b.score - a.score).slice(0, 60);
    }
    index = 0;
    draw();
  };

  const draw = () => {
    list.replaceChildren(
      ...(items.length
        ? items.map((item, i) =>
            h(
              'button.palette-item' + (i === index ? '.active' : ''),
              { onclick: () => choose(item), onmousemove: () => i !== index && ((index = i), mark()) },
              icon(item.icon, 16),
              h('span.palette-title', null, item.title),
              item.sub ? h('span.palette-sub', null, item.sub) : null,
              item.hint ? h('kbd', null, item.hint) : null,
            ),
          )
        : [h('div.palette-none', null, t('palette.none'))]),
    );
  };
  const mark = () => {
    list.querySelectorAll('.palette-item').forEach((el, i) => el.classList.toggle('active', i === index));
    list.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
  };

  input.oninput = compute;
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) index = Math.min(items.length - 1, index + 1);
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) index = Math.max(0, index - 1);
    else if (e.key === 'Enter') {
      if (items[index]) choose(items[index]);
    } else return;
    e.preventDefault();
    mark();
  };

  $('#overlays').append(back);
  input.focus();
  compute();
  if (settings.root) {
    void backend.listFiles(settings.root).then((f) => {
      files = f;
      if (input.value.trim()) compute();
    });
  }
}

// ───────────────────────── nastavení ─────────────────────────

function openSettings(): void {
  const changed = () => {
    saveSettings();
    app.applyTheme();
    app.applyLook();
    emit('settings');
  };
  const row = (label: string, control: HTMLElement, sub?: string) =>
    h('div.set-row', null, h('div.set-label', null, h('span', null, label), sub ? h('small', null, sub) : null), control);
  // Vlastní rozbalovací nabídka místo systémového <select>, který se v okně aplikace na macOS neotevírá.
  const select = <T extends string | number>(value: T, options: [T, string][], set: (v: T) => void) => {
    let current = value;
    const label = h('span', null, options.find(([v]) => v === current)?.[1] ?? String(current));
    const el = h(
      'button.input.dropdown',
      {
        type: 'button',
        'aria-haspopup': 'menu',
        onclick: () =>
          popupMenu(
            options.map(([v, text]) => ({
              label: text,
              checked: v === current,
              run: () => {
                current = v;
                label.textContent = text;
                set(v);
                changed();
              },
            })),
            el,
          ),
      },
      label,
      icon('chevron', 12),
    );
    return el;
  };
  const toggle = (value: boolean, set: (v: boolean) => void) => {
    const el = h('input.switch', {
      type: 'checkbox',
      checked: value,
      onchange: () => {
        set(el.checked);
        changed();
      },
    }) as HTMLInputElement;
    return el;
  };

  const sizeLabel = h('span.set-value', null, settings.fontSize + ' px');
  const size = h('input', {
    type: 'range',
    min: '12',
    max: '26',
    step: '1',
    value: String(settings.fontSize),
    oninput: () => {
      settings.fontSize = Number((size as HTMLInputElement).value);
      sizeLabel.textContent = settings.fontSize + ' px';
      changed();
    },
  });

  const body = h(
    'div.settings',
    null,
    row(
      t('set.language'),
      select(settings.lang, [['auto', t('set.language.auto')], ...languages().map((l) => [l.code, l.name] as [string, string])], (v) => {
        settings.lang = v;
        saveSettings();
        app.changeLanguage();
        // Okno nastavení se znovu vykreslí v novém jazyce.
        setTimeout(openSettings);
      }),
    ),
    row(
      t('set.theme'),
      select(settings.theme, [['auto', t('set.theme.auto')], ['light', t('set.theme.light')], ['dark', t('set.theme.dark')]], (v) => (settings.theme = v)),
    ),
    row(
      t('set.font'),
      select(settings.font, [['sans', t('set.font.sans')], ['serif', t('set.font.serif')], ['mono', t('set.font.mono')]], (v) => (settings.font = v)),
    ),
    row(t('set.font_size'), h('div.set-range', null, size, sizeLabel)),
    row(
      t('set.line_width'),
      select(
        settings.lineWidth,
        [[620, t('set.line_width.narrow')], [760, t('set.line_width.medium')], [920, t('set.line_width.wide')], [0, t('set.line_width.full')]],
        (v) => (settings.lineWidth = v),
      ),
    ),
    row(
      t('set.default_kind'),
      select(settings.defaultKind, [['md', t('kind.md')], ['txt', t('kind.txt')]], (v) => (settings.defaultKind = v)),
    ),
    row(
      t('set.notes_dir'),
      h(
        'div.set-folder',
        null,
        h('span', { title: settings.notesDir ?? '' }, settings.notesDir ? basename(settings.notesDir) : t('set.notes_dir.none')),
        h(
          'button.btn',
          {
            onclick: async () => {
              await app.chooseNotesDir();
              openSettings();
            },
          },
          t('dlg.saveas.change'),
        ),
        settings.notesDir
          ? h(
              'button.btn',
              {
                title: t('set.notes_dir.clear'),
                onclick: () => {
                  app.setNotesDir(null);
                  openSettings();
                },
              },
              '×',
            )
          : null,
      ),
      t('set.notes_dir.sub'),
    ),
    row(t('set.autosave'), toggle(settings.autosave, (v) => (settings.autosave = v)), t('set.autosave.sub')),
    row(
      t('set.spellcheck'),
      toggle(settings.spellcheck, (v) => {
        settings.spellcheck = v;
        setTimeout(() => app.changeLanguage());
      }),
      t('set.spellcheck.sub'),
    ),
    row(t('set.toolbar'), toggle(settings.toolbar, (v) => (settings.toolbar = v))),
    row(t('set.auto_update'), toggle(settings.autoUpdate, (v) => (settings.autoUpdate = v)), t('set.auto_update.sub')),
    h(
      'div.set-version',
      null,
      h('span', null, 'Lístek · ' + t('app.version', { v: appVersion })),
      h('button.btn', { onclick: () => run('check_update') }, t('cmd.check_update')),
    ),
  );

  void modal({ title: t('set.title'), body, wide: true, buttons: [{ label: t('set.done'), value: 'ok', kind: 'primary' }] });
}

export function initPalette(): void {
  uiActions.palette = openPalette;
  uiActions.settings = openSettings;
}
