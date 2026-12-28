# Lístek

Jednoduchý, rychlý editor **Markdownu** a **prostého textu**. Soubory jsou obyčejné `.md` a `.txt` na vašem disku, žádný vlastní formát, žádný export.

Aplikace je postavená na [Tauri](https://tauri.app) (Rust + systémový WebView): má pár megabajtů, startuje okamžitě a stejný kód se dá přeložit pro macOS, Windows i Linux.

## Co umí

- **Tři režimy Markdownu**, přepínané jedním stiskem (`⌘E`):
  - *Živě*: formátování se ukazuje přímo při psaní, značky (`#`, `**`, `[ ]`…) se schovají, jakmile z řádku odejdete
  - *Zdroj*: čistý Markdown se vším všudy
  - *Čtení*: hotový dokument
- **Postranní panel se složkou**: strom souborů, drobečková navigace, nový soubor a složka na jedno klepnutí, přejmenování, přesun do koše, „Ukázat ve Finderu“
- **Karty** s více otevřenými dokumenty, přetahováním se dají řadit
- **Nic se neztratí**: soubory na disku se ukládají samy, neuložené koncepty a otevřené karty přežijí zavření aplikace
- **Rychlé otevření a příkazy** (`⌘P`): přibližné hledání souborů ve složce i všech příkazů
- **Hledání ve složce** (`⇧⌘F`) napříč všemi textovými soubory, **najít a nahradit** v dokumentu (`⌘F`)
- **Osnova** dokumentu podle nadpisů
- Panel nástrojů a zkratky: tučně `⌘B`, kurzíva `⌘I`, odkaz `⌘K`, nadpisy `⌘1`–`⌘6`, seznamy, úkoly, citace, tabulka, blok kódu
- **Tabulky**: v režimu Živě se vykreslují jako skutečné tabulky
- **Vkládání formátovaného textu**: obsah zkopírovaný z webu, Poznámek, Wordu nebo tabulkového editoru se při vložení převede na Markdown (nadpisy, seznamy, odkazy, tabulky); jedno `⌘Z` vrátí prostý text
- **Úprava tabulek přímo v buňkách**: klepnutím do buňky se píše, `Tab` a `Enter` přecházejí mezi buňkami, pravé tlačítko přidává a maže řádky a sloupce a nastavuje zarovnání
- **Obrázky**: zobrazují se v režimu Živě i při čtení; jdou vložit ze schránky, přetažením do okna nebo tlačítkem a uloží se do složky `assets` vedle poznámky
- **Automatické aktualizace**: Lístek při spuštění zjistí, jestli vyšla nová verze, a nabídne její instalaci
- **Rychlé poznámky**: po nastavení výchozí složky se nová poznámka (`⌘N`) uloží sama, pojmenovaná podle prvního řádku; přes „Uložit jako“ ji lze přesunout jinam
- **Oblíbené**: připnuté složky a soubory nahoře v postranním panelu, dostupné jedním klepnutím
- **Přesouvání souborů** mezi složkami přetažením v postranním panelu
- **Historie verzí**: Lístek si drží starší podoby každého souboru a umí se k nim vrátit (Soubor → Historie verzí)
- **Export do PDF** jedním příkazem, včetně tabulek a obrázků
- **Další typy souborů**: CSV se zobrazuje jako tabulka, JSON, YAML, CSS a další se obarvují
- **Změna velikosti obrázku** tažením za roh
- Chytré drobnosti: pokračování seznamů po Enteru, zaškrtávání úkolů klepnutím, vložení adresy přes vybraný text z něj udělá odkaz, `⌘`+klepnutí odkaz otevře
- **Soustředěné psaní** (`⇧⌘D`), světlý a tmavý vzhled, volba písma, velikosti a šířky textu
- Počet slov, znaků a doba čtení ve stavovém řádku
- **Export do HTML** a tisk / uložení jako PDF
- Sledování změn na disku: když soubor upraví jiný program, Lístek ho načte znovu
- Otevírání souborů přetažením do okna, dvojklikem ve Finderu nebo přes „Otevřít v aplikaci“
- Rozhraní **česky a anglicky**, další jazyky se přidávají jedním souborem

Na Windows a Linuxu je místo `⌘` klávesa `Ctrl`.

## Stažení

Po každé změně v repozitáři sestaví GitHub aplikaci sám: záložka **Actions** → poslední běh **Build** → dole **Artifacts** → `Listek-macOS` (obsahuje `.dmg` pro Macy s Apple Silicon; buildy pro Intel, Windows a Linux jdou zapnout v `.github/workflows/build.yml`).

Aplikace není podepsaná vývojářským certifikátem Apple, takže ji macOS napoprvé odmítne otevřít. Stačí jednou:

1. přetáhnout Lístek do složky Aplikace a zkusit ho spustit,
2. otevřít **Nastavení systému → Soukromí a zabezpečení** a dole zvolit **Přesto otevřít**.

Případně v Terminálu:

```bash
xattr -cr /Applications/Listek.app
```

## Vývoj

Potřebujete [Node.js](https://nodejs.org) 20+ a [Rust](https://rustup.rs).

```bash
npm install
```

Spuštění aplikace ve vývojovém režimu:

```bash
npm run app:dev
```

Sestavení instalátoru pro systém, na kterém právě jste:

```bash
npm run app:build
```

Jen rozhraní v prohlížeči (bez nativní části, soubory se drží v paměti prohlížeče):

```bash
npm run dev
```

## Verze

Verze se zobrazuje na úvodní obrazovce, v nastavení a v okně „O aplikaci“. Začíná na 0.01 a s každým vydáním se zvyšuje o jeden krok (0.02, 0.03 …). Zvýšení ve všech souborech najednou:

```bash
npm run bump
```

Technicky je verze zapsaná jako `0.2.0`, zobrazuje se jako `0.02`.

## Vydání nové verze

Stačí `npm run bump` a commit do `main`. GitHub pozná, že tahle verze ještě nevyšla, sestaví aplikaci a zveřejní vydání se souborem `latest.json`. Nainstalovaný Lístek si podle něj novou verzi najde sám.

Aktualizační balíčky jsou podepsané. Soukromý klíč je uložený jen v nastavení repozitáře jako secret `TAURI_SIGNING_PRIVATE_KEY`, veřejný klíč je v `src-tauri/tauri.conf.json`. Bez secretu se sestaví běžný instalátor bez podpory aktualizací. Repozitář musí být veřejný, jinak si aplikace vydání nestáhne.

## Struktura

| Cesta | Obsah |
| --- | --- |
| `src-tauri/src/lib.rs` | nativní část: soubory, koš, hledání, menu, otevírání souborů ze systému |
| `src/app.ts` | dokumenty, karty, ukládání, relace, operace se soubory |
| `src/editor.ts`, `src/livePreview.ts` | editor (CodeMirror 6) a živý náhled Markdownu |
| `src/mdCommands.ts` | formátovací příkazy |
| `src/table.ts`, `src/paste.ts`, `src/pdf.ts` | model tabulek, převod schránky na Markdown, export do PDF |
| `src/commands.ts` | seznam příkazů a klávesových zkratek |
| `src/ui/` | postranní panel, karty, panel nástrojů, paleta, nastavení, dialogy |
| `src/locales/` | překlady |
| `src/backend.ts` | most mezi rozhraním a nativní částí (+ náhradní disk pro prohlížeč) |

## Přidání jazyka

Zkopírujte `src/locales/en.json` například jako `de.json`, změňte `"_name"` na název jazyka a přeložte hodnoty. Jazyk se sám objeví v nastavení. Chybějící klíče se doplní z angličtiny.

## Přidání dalšího typu souboru

Typ dokumentu určuje `kindOf()` v `src/paths.ts`; rozšíření editoru pro daný typ se skládají ve funkci `extensions()` v `src/editor.ts`.
