# ctxbill

**Your coding agent reads thousands of tokens before you type the first word. ctxbill shows which files they come from and what to cut.**

[Русская версия](README.ru.md)

Output for a sample project:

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

## Use

Run it in a project folder. It needs Node.js 20 or newer, has no dependencies, sends nothing anywhere and changes no files.

```bash
npx github:cacawaca/ctxbill                  # Claude Code
npx github:cacawaca/ctxbill --agent cursor   # or codex, gemini, copilot
npx github:cacawaca/ctxbill --project-only --budget 5000   # in CI: fails when the project's files grow past the budget
```

| Option | Effect |
| :- | :- |
| `--agent <name>` | `claude` (default), `codex`, `gemini`, `cursor`, `copilot` |
| `--budget <n>` | exit with 1 when the total is over n tokens |
| `--project-only` | ignore everything in your home folder |
| `--window <n>` | context window size, default 200000 |
| `--all` | full lists, plus every skill and agent description |
| `--json` | machine-readable output |

Exit codes: 0 ok, 1 over the budget, 2 bad usage.

## What it counts

| Agent | Loaded at start | Listed as "loaded later" |
| :- | :- | :- |
| Claude Code | managed, user, parent and project `CLAUDE.md`, `CLAUDE.local.md`, their `@imports`, `.claude/rules` without `paths`, auto memory, names and descriptions of skills, commands and agents, also from enabled plugins | skill and agent bodies, rules with `paths`, `CLAUDE.md` in subfolders |
| Codex | `~/.codex/AGENTS.md` and one `AGENTS.md` (or `AGENTS.override.md`) per folder from the Git root | |
| Gemini CLI | `GEMINI.md` for the user, parents and project, with imports | `GEMINI.md` in subfolders |
| Cursor | `.cursor/rules` with `alwaysApply: true`, descriptions of the others, `AGENTS.md`, `.cursorrules` | the other rules |
| GitHub Copilot | `.github/copilot-instructions.md`, instructions with `applyTo: "**"`, the nearest `AGENTS.md` | the other instructions |

The Claude Code rules follow its documentation on [memory](https://code.claude.com/docs/en/memory) and [skills](https://code.claude.com/docs/en/skills). Some details that are easy to miss:

- `AGENTS.md` is read only if there is no `CLAUDE.md` in the project or above it.
- `@imports` load in full, so splitting a long file into imports saves nothing.
- Skill descriptions share a budget of 1% of the context window. Beyond it, Claude Code drops descriptions, and those skills may stop triggering by themselves.
- HTML comments on their own lines in `CLAUDE.md` are not sent, so they are free.

The advice covers files over 200 lines with their largest sections, lines repeated across files, long or cut descriptions, broken imports, and files the agent ignores.

## Limits

- Token counts are estimates, not a tokenizer: 4 ASCII characters per token, 2.5 for other alphabets, 1 for Chinese, Japanese and Korean. Use them to compare files, not to predict a bill.
- The built-in system prompt, tools, MCP tool descriptions and text added by hooks are not counted. MCP servers are only listed, because their size is known only when they run. In Claude Code, `/context` shows the real totals; ctxbill adds the breakdown by file, works without a session, and runs in CI.
- Not covered: skills synced as claude.ai plugins, folders added with `--add-dir`, and instructions set in managed settings or in the Cursor and Copilot apps.
- Repeated text is found by whole lines. The same rule in other words is not noticed.

## License

MIT
