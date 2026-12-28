// Zvýší verzi o jeden krok (0.01 → 0.02 → … → 0.99 → 1.00) ve všech souborech, kde je zapsaná.
// Zobrazovaná verze „0.02“ odpovídá technickému zápisu 0.2.0 (hlavní.vedlejší.0).
import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let [major, minor] = pkg.version.split('.').map(Number);
minor += 1;
if (minor > 99) {
  major += 1;
  minor = 0;
}
const old = pkg.version;
const next = `${major}.${minor}.0`;

const edit = (file, fn) => writeFileSync(file, fn(readFileSync(file, 'utf8')));

edit('package.json', (s) => s.replace(`"version": "${old}"`, `"version": "${next}"`));
edit('package-lock.json', (s) => {
  const lock = JSON.parse(s);
  lock.version = next;
  if (lock.packages?.['']) lock.packages[''].version = next;
  return JSON.stringify(lock, null, 2) + '\n';
});
edit('src-tauri/Cargo.toml', (s) => s.replace(/^version = ".*"$/m, `version = "${next}"`));
edit('src-tauri/Cargo.lock', (s) => s.replace(/(name = "listek"\nversion = ")[^"]*"/, `$1${next}"`));

console.log(`${old} → ${next}  (zobrazí se jako ${major}.${String(minor).padStart(2, '0')})`);
