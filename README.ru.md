# ctxbill

![ctxbill: что агент загружает до вашего первого слова](docs/cover.svg)

**Агент читает тысячи токенов ещё до вашего первого слова. ctxbill показывает, из каких файлов они берутся и что можно убрать.**

[English version](README.md)

Пример на учебном проекте:

```console
$ npx github:cacawaca/ctxbill --budget 5000
shop: loaded by Claude Code before you type anything

   ~4,698    217 lines  CLAUDE.md
     ~303     14 lines  docs/api.md  (imported by CLAUDE.md)
      ~73      6 lines  ~/.claude/CLAUDE.md
      ~26               1 skill description (project)
      ~20               1 agent description (project)
  -------
   ~5,120  tokens in total, 2.6% of a 200,000 window

Loaded later, only when needed
      ~95     24 lines  skill release  (when used)
      ~13      7 lines  .claude/rules/sql.md  (when a matching file is opened)
       ~5      5 lines  agent reviewer  (in its own context)

Not counted: the built-in system prompt and tools, and 2 MCP servers (postgres, sentry): their size is known only at run time. /context in Claude Code shows the real numbers.

What to change
  - CLAUDE.md has 217 lines (~4,698 tokens). The Claude Code docs suggest under 200. Largest sections: "Release checklist" ~3,277, "Layout" ~1,032, "Error handling" ~284. Move parts that matter for some files only into .claude/rules/ with a `paths:` field, and procedures into a skill. Splitting it into @imports saves nothing.
  - 3 repeated lines (~65 tokens): CLAUDE.md:12 = ~/.claude/CLAUDE.md:4, CLAUDE.md:13 = ~/.claude/CLAUDE.md:5, CLAUDE.md:14 = ~/.claude/CLAUDE.md:6. Keep one copy.
  - AGENTS.md is not read by Claude Code, because a CLAUDE.md exists. If Claude should follow it too, add `@AGENTS.md` to CLAUDE.md.

Other agents, project files only: Codex ~11, Cursor ~11, GitHub Copilot ~11 (--agent <name> for details)

✗ Over the budget of 5,000 by ~120 tokens.
```

## Как пользоваться

Запустите в папке проекта. Нужен Node.js 20 или новее. Зависимостей нет, данные никуда не отправляются, файлы не меняются.

```bash
npx github:cacawaca/ctxbill                  # Claude Code
npx github:cacawaca/ctxbill --agent cursor   # или codex, gemini, copilot
npx github:cacawaca/ctxbill --project-only --budget 5000   # для CI: ошибка, если файлы проекта выросли больше лимита
```

| Параметр | Что делает |
| :- | :- |
| `--agent <имя>` | `claude` (по умолчанию), `codex`, `gemini`, `cursor`, `copilot` |
| `--budget <n>` | код возврата 1, если в сумме больше n токенов |
| `--project-only` | не смотреть файлы в домашней папке |
| `--window <n>` | размер контекстного окна, по умолчанию 200000 |
| `--all` | полные списки и все описания скиллов и агентов |
| `--json` | вывод для скриптов |

Коды возврата: 0 всё в порядке, 1 лимит превышен, 2 ошибка в параметрах.

## Что считается

| Агент | Загружается сразу | Показано как «loaded later» |
| :- | :- | :- |
| Claude Code | `CLAUDE.md` организации, пользователя, родительских папок и проекта, `CLAUDE.local.md`, их `@импорты`, `.claude/rules` без `paths`, автопамять, имена и описания скиллов, команд и агентов, в том числе из включённых плагинов | тексты скиллов и агентов, правила с `paths`, `CLAUDE.md` во вложенных папках |
| Codex | `~/.codex/AGENTS.md` и по одному `AGENTS.md` (или `AGENTS.override.md`) на папку от корня Git | |
| Gemini CLI | `GEMINI.md` пользователя, родительских папок и проекта, с импортами | `GEMINI.md` во вложенных папках |
| Cursor | `.cursor/rules` с `alwaysApply: true`, описания остальных правил, `AGENTS.md`, `.cursorrules` | остальные правила |
| GitHub Copilot | `.github/copilot-instructions.md`, инструкции с `applyTo: "**"`, ближайший `AGENTS.md` | остальные инструкции |

Правила для Claude Code взяты из его документации о [памяти](https://code.claude.com/docs/en/memory) и [скиллах](https://code.claude.com/docs/en/skills). Что легко упустить:

- `AGENTS.md` читается, только если ни в проекте, ни выше нет `CLAUDE.md`.
- `@импорты` загружаются целиком, поэтому разбивка длинного файла на части ничего не экономит.
- На все описания скиллов отведён 1% контекстного окна. Лишние описания Claude Code отбрасывает, и такие скиллы могут перестать срабатывать сами.
- HTML-комментарии на отдельных строках `CLAUDE.md` в контекст не попадают, за них платить не нужно.

Советы касаются файлов длиннее 200 строк (с самыми большими разделами), строк, повторённых в разных файлах, длинных и обрезанных описаний, битых импортов и файлов, которые агент не читает.

## Ограничения

- Токены посчитаны приблизительно, без токенизатора: 4 символа ASCII на токен, 2,5 для других алфавитов, 1 для китайского, японского и корейского. Так удобно сравнивать файлы, но не предсказывать счёт.
- Не считаются встроенный системный промпт, инструменты, описания MCP-инструментов и текст от хуков. MCP-серверы только перечислены: их размер виден лишь при запуске. Настоящие суммы в Claude Code показывает `/context`. ctxbill добавляет разбивку по файлам, работает без сессии и годится для CI.
- Не учитываются плагины, синхронизированные с claude.ai, папки из `--add-dir`, а также инструкции из настроек организации и приложений Cursor и Copilot.
- Повторы ищутся по целым строкам. То же правило другими словами не заметит.

<!-- family -->
## Другие инструменты

Маленькие, без зависимостей, каждый делает одно дело.

| | |
| :- | :- |
| **Экономия токенов** | [bigreads](https://github.com/cacawaca/bigreads) · [cachebreak](https://github.com/cacawaca/cachebreak) · [codeskim](https://github.com/cacawaca/codeskim) · [jsonslim](https://github.com/cacawaca/jsonslim) · [schemabrief](https://github.com/cacawaca/schemabrief) · [abbench](https://github.com/cacawaca/abbench) |
| **Дизайн** | [a11ypeek](https://github.com/cacawaca/a11ypeek) · [contrastfix](https://github.com/cacawaca/contrastfix) · [darkgap](https://github.com/cacawaca/darkgap) · [design-direction](https://github.com/cacawaca/design-direction) · [huekit](https://github.com/cacawaca/huekit) · [offgrid](https://github.com/cacawaca/offgrid) · [sloplook](https://github.com/cacawaca/sloplook) · [spriteproof](https://github.com/cacawaca/spriteproof) |
| **Безопасность** | [hiddenink](https://github.com/cacawaca/hiddenink) · [redactpipe](https://github.com/cacawaca/redactpipe) · [skillguard](https://github.com/cacawaca/skillguard) · [staylane](https://github.com/cacawaca/staylane) |
| **Код и агенты** | [shiftbook](https://github.com/cacawaca/shiftbook) · [agentsync](https://github.com/cacawaca/agentsync) · [diffdesk](https://github.com/cacawaca/diffdesk) · [envgap](https://github.com/cacawaca/envgap) · [ghostimport](https://github.com/cacawaca/ghostimport) · [handoff](https://github.com/cacawaca/handoff) · [lazyscan](https://github.com/cacawaca/lazyscan) · [realapi](https://github.com/cacawaca/realapi) · [truexit](https://github.com/cacawaca/truexit) · [winwise](https://github.com/cacawaca/winwise) |
| **Разработка ИИ-приложений** | [anytoken](https://github.com/cacawaca/anytoken) · [fakellm](https://github.com/cacawaca/fakellm) · [jsonmend](https://github.com/cacawaca/jsonmend) · [mcpcheck](https://github.com/cacawaca/mcpcheck) · [mdchunk](https://github.com/cacawaca/mdchunk) · [minieval](https://github.com/cacawaca/minieval) · [sturdyfetch](https://github.com/cacawaca/sturdyfetch) |
| **Тексты и данные** | [csvpeek](https://github.com/cacawaca/csvpeek) · [deslop](https://github.com/cacawaca/deslop) · [i18ngap](https://github.com/cacawaca/i18ngap) · [keepaccents](https://github.com/cacawaca/keepaccents) · [readmeproof](https://github.com/cacawaca/readmeproof) · [texttraps](https://github.com/cacawaca/texttraps) · [srtcheck](https://github.com/cacawaca/srtcheck) |
<!-- /family -->

Лицензия: MIT
