import * as app from '../app';
import { backend } from '../backend';
import { commands, run } from '../commands';
import { $, debounce, h, icon } from '../dom';
import { editorRedo, editorUndo, view } from '../editor';
import { t } from '../i18n';
import * as md from '../mdCommands';
import { basename, dirname } from '../paths';
import { appVersion, keyLabel, type Mode, on, settings } from '../store';
import { popupMenu } from './dialogs';

const keysOf = (id: string) => {
  const k = commands.find((c) => c.id === id)?.keys;
  return k ? keyLabel(k) : '';
};
const tip = (label: string, keys?: string) => (keys ? `${label} (${keys})` : label);

// ───────────────────────── karty ─────────────────────────

let dragged: app.Doc | null = null;

function renderTabs(): void {
  const bar = $('#tabs');
  const current = app.active();
  const tabs = app.docs.map((doc, index) => {
    const name = app.displayName(doc);
    const el = h(
      'div.tab' + (doc === current ? '.active' : '') + (doc.dirty ? '.dirty' : '') + (doc.path ? '' : '.draft'),
      {
        title: doc.path ?? name,
        draggable: true,
        onmousedown: (e: MouseEvent) => {
          if (e.button === 1) {
            e.preventDefault();
            void app.closeDoc(doc);
          } else if (e.button === 0 && doc !== app.active()) app.activate(doc);
        },
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault();
          popupMenu(
            [
              { label: t('ctx.close'), hint: keysOf('close_tab'), run: () => void app.closeDoc(doc) },
              { label: t('ctx.close_others'), run: () => void app.closeOthers(doc) },
              { label: t('ctx.close_all'), run: () => void app.closeAll() },
              ...(doc.path
                ? [
                    {},
                    { label: t('cmd.history'), run: () => (app.activate(doc), run('history')) },
                    { label: t('ctx.reveal'), run: () => void backend.reveal(doc.path!) },
                    { label: t('ctx.copy_path'), run: () => void app.copyText(doc.path!) },
                  ]
                : []),
            ],
            { x: e.clientX, y: e.clientY },
          );
        },
        ondragstart: (e: DragEvent) => {
          dragged = doc;
          e.dataTransfer?.setData('text/plain', name);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        },
        ondragover: (e: DragEvent) => dragged && e.preventDefault(),
        ondrop: (e: DragEvent) => {
          e.preventDefault();
          if (dragged) app.moveTab(dragged, index);
          dragged = null;
        },
        ondragend: () => (dragged = null),
      },
      icon(doc.kind, 15),
      h('span.tab-name', null, name),
      h(
        'button.tab-close',
        {
          title: tip(t('cmd.close_tab'), keysOf('close_tab')),
          onmousedown: (e: MouseEvent) => e.stopPropagation(),
          onclick: (e: MouseEvent) => {
            e.stopPropagation();
            void app.closeDoc(doc);
          },
        },
        h('span.tab-dot'),
        icon('x', 13),
      ),
    );
    return el;
  });
  bar.replaceChildren(
    h('button.icon-btn.sidebar-toggle', { title: tip(t('tb.sidebar'), keysOf('toggle_sidebar')), onclick: () => run('toggle_sidebar') }, icon('sidebar', 17)),
    h('div.tab-list', { 'data-tauri-drag-region': true }, ...tabs),
    h(
      'button.icon-btn.new-tab',
      {
        title: tip(t('tb.new_tab'), keysOf('new_md')),
        onclick: () => run(settings.defaultKind === 'md' ? 'new_md' : 'new_txt'),
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault();
          popupMenu(
            [
              { label: t('cmd.new_md'), hint: keysOf('new_md'), run: () => run('new_md') },
              { label: t('cmd.new_txt'), hint: keysOf('new_txt'), run: () => run('new_txt') },
            ],
            e.currentTarget as HTMLElement,
          );
        },
      },
      icon('plus', 17),
    ),
    h('span.spacer', { 'data-tauri-drag-region': true }),
    h('button.icon-btn', { title: tip(t('cmd.palette'), keysOf('palette')), onclick: () => run('palette') }, icon('search', 16)),
    h('button.icon-btn', { title: tip(t('cmd.settings'), keysOf('settings')), onclick: () => run('settings') }, icon('settings', 16)),
  );
  bar.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ───────────────────────── panel nástrojů ─────────────────────────

function renderToolbar(): void {
  const bar = $('#toolbar');
  const doc = app.active();
  if (!doc) return void bar.replaceChildren();
  const isMd = doc.kind === 'md';
  const reading = app.isReading(doc);
  const mod = (k: string) => keyLabel('mod+' + k);

  // mousedown + preventDefault: klepnutí na nástroj nesebere editoru kurzor.
  const btn = (ic: string | HTMLElement, label: string, action: () => void, keys?: string) =>
    h(
      'button.tool',
      {
        title: tip(label, keys),
        disabled: reading,
        onmousedown: (e: MouseEvent) => e.preventDefault(),
        onclick: action,
      },
      typeof ic === 'string' ? icon(ic, 17) : ic,
    );
  const glyph = (text: string, cls = '') => h('span.glyph' + (cls ? '.' + cls : ''), null, text);
  const sep = () => h('span.tool-sep');

  // Uložit funguje i v režimu čtení; tečka upozorní na neuložené změny nebo koncept.
  const saveBtn = h(
    'button.tool.save-tool',
    {
      title: tip(t('cmd.save'), keysOf('save')),
      onmousedown: (e: MouseEvent) => e.preventDefault(),
      onclick: () => run('save'),
    },
    icon('save', 17),
    h('i.save-dot'),
  );
  const left: HTMLElement[] = [
    saveBtn,
    sep(),
    btn('undo', t('tb.undo'), editorUndo, mod('z')),
    btn('redo', t('tb.redo'), editorRedo, keyLabel('mod+shift+z')),
  ];
  if (isMd) {
    const headingBtn = btn(glyph('H', 'heading'), t('tb.heading'), () =>
      popupMenu(
        [
          ...[1, 2, 3, 4].map((n) => ({ label: t('tb.h', { n }), hint: mod(String(n)), run: () => md.setHeading(view, n) })),
          {},
          { label: t('tb.paragraph'), run: () => md.setHeading(view, 0) },
        ],
        headingBtn,
      ),
    );
    left.push(
      sep(),
      headingBtn,
      btn(glyph('B', 'bold'), t('tb.bold'), () => md.toggleWrap(view, '**'), mod('b')),
      btn(glyph('I', 'italic'), t('tb.italic'), () => md.toggleWrap(view, '*'), mod('i')),
      btn(glyph('S', 'strike'), t('tb.strike'), () => md.toggleWrap(view, '~~'), keyLabel('mod+shift+x')),
      btn('code', t('tb.code'), () => md.toggleWrap(view, '`'), keyLabel('mod+shift+c')),
      btn('link', t('tb.link'), () => md.insertLink(view, t('tb.link.text')), mod('k')),
      sep(),
      btn('ul', t('tb.ul'), () => md.toggleBullet(view)),
      btn('ol', t('tb.ol'), () => md.toggleOrdered(view)),
      btn('task', t('tb.task'), () => md.toggleTask(view)),
      btn('quote', t('tb.quote'), () => md.toggleQuote(view)),
      sep(),
      btn('codeblock', t('tb.codeblock'), () => md.insertCodeBlock(view)),
      btn('table', t('tb.table'), () => md.insertTable(view, t('tb.table.h'), t('tb.table.c'), settings.mode === 'live')),
      btn('image', t('tb.image'), () => void app.pickAndInsertImages()),
      btn('hr', t('tb.hr'), () => md.insertHr(view)),
    );
  }

  const right: HTMLElement[] = [];
  if (isMd) {
    const modes: Mode[] = ['live', 'source', 'read'];
    right.push(
      h(
        'div.segmented',
        { role: 'tablist', title: tip(t('cmd.cycle_mode'), keysOf('cycle_mode')) },
        ...modes.map((m) =>
          h(
            'button' + (settings.mode === m ? '.active' : ''),
            { title: t(`mode.${m}.tip`), onmousedown: (e: MouseEvent) => e.preventDefault(), onclick: () => app.setMode(m) },
            t('mode.' + m),
          ),
        ),
      ),
    );
  }
  if (app.isCsv(doc)) {
    right.push(
      h(
        'div.segmented',
        { role: 'tablist', title: tip(t('cmd.cycle_mode'), keysOf('cycle_mode')) },
        ...([true, false] as const).map((table) =>
          h(
            'button' + (settings.csvTable === table ? '.active' : ''),
            { onmousedown: (e: MouseEvent) => e.preventDefault(), onclick: () => app.setCsvTable(table) },
            t(table ? 'csv.table' : 'csv.text'),
          ),
        ),
      ),
    );
  }
  right.push(
    h(
      'button.tool',
      { title: tip(t('cmd.zen'), keysOf('zen')), onmousedown: (e: MouseEvent) => e.preventDefault(), onclick: () => run('zen') },
      icon('focus', 17),
    ),
  );

  bar.replaceChildren(h('div.tools', null, ...left), h('span.spacer'), h('div.tools', null, ...right));
  updateSaveTool();
}

function updateSaveTool(): void {
  const doc = app.active();
  document.querySelector('.save-tool')?.classList.toggle('attention', !!doc && (doc.dirty || !doc.path));
}

// ───────────────────────── stavový řádek ─────────────────────────

function countWords(text: string): number {
  const m = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

function renderStatus(): void {
  const bar = $('#status');
  const doc = app.active();
  if (!doc) return void bar.replaceChildren();

  let stateText: string, stateClass: string;
  if (doc.saving) [stateText, stateClass] = [t('status.saving'), 'saving'];
  else if (!doc.path) [stateText, stateClass] = [t('status.draft'), 'draft'];
  else if (doc.dirty) [stateText, stateClass] = [t('status.unsaved'), 'unsaved'];
  else [stateText, stateClass] = [t('status.saved'), 'saved'];

  // Vložená data obrázků (base64) se do počtu slov a znaků nepočítají.
  const text = app
    .docText(doc)
    .toString()
    .replace(/<?data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+>?/gi, '');
  const words = countWords(text);
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const stats = [t('status.words', { n: words }), t('status.chars', { n: text.length })];
  if (words >= 200) stats.push(t('status.read', { n: Math.max(1, Math.round(words / 200)) }));
  if (!sel.empty) stats.push(t('status.sel', { n: sel.to - sel.from }));

  bar.replaceChildren(
    h('span.state.' + stateClass, null, h('i'), stateText),
    doc.path
      ? h(
          'button.status-btn.path',
          { title: doc.path, onclick: () => void backend.reveal(doc.path!) },
          basename(dirname(doc.path)) + ' › ' + basename(doc.path),
        )
      : h('button.status-btn', { onclick: () => run('save') }, t('cmd.save') + '…'),
    h('span.spacer'),
    h('span.stat', null, stats.join(' · ')),
    h('span.stat.pos', null, t('status.pos', { l: line.number, c: sel.head - line.from + 1 })),
    h(
      'button.status-btn',
      {
        title: doc.path ? '' : t('status.kind.tip'),
        onclick: (e: MouseEvent) => {
          if (doc.path) return;
          popupMenu(
            (['md', 'txt'] as const).map((k) => ({ label: t('kind.' + k), checked: doc.kind === k, run: () => app.setKind(doc, k) })),
            e.currentTarget as HTMLElement,
          );
        },
      },
      t('kind.' + doc.kind),
    ),
  );
}

// ───────────────────────── úvodní obrazovka ─────────────────────────

function renderWelcome(): void {
  const el = $('#welcome');
  if (app.active()) return void el.replaceChildren();
  const card = (ic: string, title: string, sub: string, id: string) =>
    h('button.card', { onclick: () => run(id) }, icon(ic, 26), h('strong', null, title), h('span', null, sub));
  const recent = settings.recentFiles.slice(0, 6);
  el.replaceChildren(
    h(
      'div.welcome-inner',
      null,
      h('div.logo', { html: LOGO }),
      h('h1', null, t('welcome.title')),
      h('p.lead', null, t('welcome.subtitle')),
      h(
        'div.cards',
        null,
        card('md', t('welcome.new_md'), t('welcome.new_md.sub'), 'new_md'),
        card('txt', t('welcome.new_txt'), t('welcome.new_txt.sub'), 'new_txt'),
        card('file', t('welcome.open_file'), keysOf('open_file'), 'open_file'),
        card('folderOpen', t('welcome.open_folder'), keysOf('open_folder'), 'open_folder'),
      ),
      recent.length
        ? h(
            'div.recent',
            null,
            h('span.label', null, t('welcome.recent')),
            ...recent.map((p) =>
              h(
                'button.link-row',
                { title: p, onclick: () => void app.openPath(p) },
                icon('clock', 15),
                h('span.recent-name', null, basename(p)),
                h('span.recent-dir', null, dirname(p)),
              ),
            ),
          )
        : null,
      settings.notesDir
        ? null
        : h(
            'button.quick-hint',
            { onclick: () => run('notes_dir') },
            icon('folderPlus', 18),
            h('span', null, h('strong', null, t('quick.hint.title')), h('small', null, t('quick.hint.text', { key: keysOf('new_md') }))),
          ),
      h('p.tip', null, t('welcome.tip', { key: keysOf('palette') })),
      h('p.version', null, t('app.version', { v: appVersion })),
    ),
  );
}

const LOGO = `<svg viewBox="0 0 1024 1024" width="84" height="84"><defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6a15c"/><stop offset="1" stop-color="#d4581c"/></linearGradient></defs><rect x="100" y="100" width="824" height="824" rx="185" fill="url(#lg)"/><g transform="rotate(-6 512 512)"><path d="M318 250h280l128 128v376a40 40 0 0 1-40 40H318a40 40 0 0 1-40-40V290a40 40 0 0 1 40-40z" fill="#fffaf0"/><path d="M598 250l128 128H638a40 40 0 0 1-40-40z" fill="#e2d3ba"/><rect x="346" y="440" width="230" height="34" rx="17" fill="#d4581c"/><rect x="346" y="524" width="312" height="26" rx="13" fill="#b9ab94"/><rect x="346" y="594" width="312" height="26" rx="13" fill="#b9ab94"/><rect x="346" y="664" width="196" height="26" rx="13" fill="#b9ab94"/></g></svg>`;

export function initChrome(): void {
  const statusLater = debounce(renderStatus, 120);
  const all = () => {
    renderTabs();
    renderToolbar();
    renderStatus();
    renderWelcome();
  };
  on('docs', () => {
    renderTabs();
    updateSaveTool();
    statusLater();
  });
  on('active', all);
  on('mode', renderToolbar);
  on('change', statusLater);
  on('cursor', statusLater);
  on('lang', all);
  on('settings', all);
  all();
}
