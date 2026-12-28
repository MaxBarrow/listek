import * as app from './app';
import { backend } from './backend';
import { openFind, view } from './editor';
import { t } from './i18n';
import { insertText } from './mdCommands';
import { emit, isMac, saveSettings, settings } from './store';

export interface Command {
  id: string;
  /** Zkratka ve tvaru "mod+shift+s"; mod = ⌘ na Macu, Ctrl jinde. */
  keys?: string;
  run: () => void;
  /** Příkaz dává smysl jen s otevřeným dokumentem. */
  needsDoc?: boolean;
}

// Otevírání oken, která žijí v UI modulech, si tyto moduly zaregistrují samy.
export const uiActions = {
  palette: () => {},
  settings: () => {},
  checkUpdate: () => {},
  history: () => {},
};

export const commands: Command[] = [
  { id: 'new_md', keys: 'mod+n', run: () => app.newDoc('md') },
  { id: 'new_txt', keys: 'mod+shift+n', run: () => app.newDoc('txt') },
  { id: 'open_file', keys: 'mod+o', run: () => void app.openFileDialog() },
  { id: 'open_folder', keys: 'mod+shift+o', run: () => void app.openFolderDialog() },
  { id: 'save', keys: 'mod+s', needsDoc: true, run: () => void app.save() },
  { id: 'save_as', keys: 'mod+shift+s', needsDoc: true, run: () => void app.saveAs() },
  { id: 'history', needsDoc: true, run: () => uiActions.history() },
  { id: 'notes_dir', run: () => void app.chooseNotesDir() },
  { id: 'close_tab', keys: 'mod+w', needsDoc: true, run: () => void app.closeDoc() },
  { id: 'palette', keys: 'mod+p', run: () => uiActions.palette() },
  {
    id: 'find',
    keys: 'mod+f',
    needsDoc: true,
    run: () => {
      if (settings.mode === 'read' && app.active()?.kind === 'md') app.setMode('live');
      if (app.isCsv(app.active()) && settings.csvTable) app.setCsvTable(false);
      openFind();
    },
  },
  {
    id: 'find_in_folder',
    keys: 'mod+shift+f',
    run: () => {
      app.showPanel('search');
      emit('focus-search');
    },
  },
  { id: 'cycle_mode', keys: 'mod+e', needsDoc: true, run: () => app.cycleMode() },
  { id: 'mode_live', needsDoc: true, run: () => app.setMode('live') },
  { id: 'mode_source', needsDoc: true, run: () => app.setMode('source') },
  { id: 'mode_read', needsDoc: true, run: () => app.setMode('read') },
  { id: 'toggle_sidebar', keys: 'mod+shift+b', run: () => app.toggleSidebar() },
  { id: 'outline', run: () => app.showPanel('outline') },
  { id: 'zen', keys: 'mod+shift+d', needsDoc: true, run: () => app.toggleZen() },
  { id: 'zoom_in', keys: 'mod+=', run: () => app.zoom(1) },
  { id: 'zoom_out', keys: 'mod+-', run: () => app.zoom(-1) },
  { id: 'zoom_reset', keys: 'mod+0', run: () => app.zoom(0) },
  { id: 'next_tab', keys: 'ctrl+tab', run: () => app.stepTab(1) },
  { id: 'prev_tab', keys: 'ctrl+shift+tab', run: () => app.stepTab(-1) },
  { id: 'export_pdf', needsDoc: true, run: () => void app.exportAsPdf() },
  { id: 'export_html', needsDoc: true, run: () => void app.exportAsHtml() },
  { id: 'print', keys: 'mod+shift+p', needsDoc: true, run: () => app.printDoc() },
  {
    id: 'insert_date',
    needsDoc: true,
    run: () => {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      insertText(view, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    },
  },
  {
    id: 'reveal',
    needsDoc: true,
    run: () => {
      const p = app.active()?.path;
      if (p) void backend.reveal(p);
    },
  },
  {
    id: 'copy_path',
    needsDoc: true,
    run: () => {
      const p = app.active()?.path;
      if (p) void app.copyText(p);
    },
  },
  {
    id: 'toggle_theme',
    run: () => {
      settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      saveSettings();
      app.applyTheme();
      emit('settings');
    },
  },
  { id: 'check_update', run: () => uiActions.checkUpdate() },
  { id: 'settings', keys: 'mod+,', run: () => uiActions.settings() },
];

const byId = new Map(commands.map((c) => [c.id, c]));
const byKeys = new Map(commands.filter((c) => c.keys).map((c) => [c.keys!, c]));
const lastRun = new Map<string, number>();

export const commandTitle = (c: Command) => t('cmd.' + c.id);

/**
 * Spustí příkaz. Stejná zkratka může přijít dvakrát (z nativního menu i z klávesnice),
 * proto se opakování během okamžiku ignoruje.
 */
export function run(id: string): void {
  const cmd = byId.get(id);
  if (!cmd) return;
  if (cmd.needsDoc && !app.active()) return;
  const now = performance.now();
  if (now - (lastRun.get(id) ?? -1e9) < 180) return;
  lastRun.set(id, now);
  cmd.run();
}

const CODE_KEYS: Record<string, string> = {
  Equal: '=',
  Minus: '-',
  Comma: ',',
  NumpadAdd: '=',
  NumpadSubtract: '-',
  Digit0: '0',
  Numpad0: '0',
};

export function initKeyboard(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('zen') && !document.querySelector('.backdrop, .popup')) {
        // Esc nejdřív zavře panel hledání editoru; teprve potom ukončí soustředěné psaní.
        if (!document.querySelector('.cm-search')) app.toggleZen(false);
        return;
      }
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod && !e.ctrlKey) return;
      const parts: string[] = [];
      if (mod) parts.push('mod');
      else if (e.ctrlKey) parts.push('ctrl');
      if (e.shiftKey) parts.push('shift');
      if (e.altKey) parts.push('alt');
      let key = e.key.toLowerCase();
      if (key === '+') key = '=';
      const combos = [[...parts, key].join('+')];
      if (CODE_KEYS[e.code]) {
        combos.push([...parts, CODE_KEYS[e.code]].join('+'));
        combos.push([...parts.filter((p) => p !== 'shift'), CODE_KEYS[e.code]].join('+'));
      }
      // Na Macu je Ctrl+Tab samostatná zkratka; jinde Ctrl = mod.
      if (!isMac && e.key === 'Tab') combos.push(['ctrl', ...(e.shiftKey ? ['shift'] : []), 'tab'].join('+'));
      for (const combo of combos) {
        const cmd = byKeys.get(combo);
        if (!cmd) continue;
        if (document.querySelector('.backdrop') && cmd.id !== 'palette') return;
        e.preventDefault();
        e.stopPropagation();
        run(cmd.id);
        return;
      }
    },
    true,
  );
}
