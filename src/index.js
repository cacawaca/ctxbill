import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { advise } from './advice.js';
import { collectClaude, managedDir } from './claude.js';
import { Loader } from './files.js';
import { collectCodex, collectCopilot, collectCursor, collectGemini } from './others.js';

export { findDuplicates, largestSections } from './advice.js';
export { dropComments, estimateTokens, findImports, parseFrontmatter } from './text.js';

const COLLECTORS = { claude: collectClaude, codex: collectCodex, gemini: collectGemini, cursor: collectCursor, copilot: collectCopilot };
export const AGENTS = Object.keys(COLLECTORS);

const realPath = (path) => { try { return realpathSync(resolve(path)); } catch { return resolve(path); } };
const sum = (items) => items.reduce((total, item) => total + item.tokens, 0);

/**
 * Estimates what one coding agent loads at session start.
 *
 * @param {string} project
 * @param {object} [options] agent, projectOnly (skip files outside the repository),
 *   window (context size in tokens), and home / configDir / managed to point it elsewhere
 */
export function audit(project = '.', options = {}) {
  const { agent = 'claude', projectOnly = false, window = 200000 } = options;
  // Resolved links make it possible to tell that a parent folder is the home folder.
  const dir = realpathSync(resolve(project));
  const home = realPath(options.home ?? homedir());
  const configDir = realPath(options.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  const loader = new Loader({ home });
  const report = COLLECTORS[agent]({ dir, home, configDir, managed: options.managed ?? managedDir(), projectOnly, window }, loader);
  report.missing = loader.missing;

  const show = (path) => displayPath(path, dir, home);
  const files = report.start.filter((item) => item.tokens > 0);
  const rows = files.map(({ path, tokens, lines, kind, scope, label, importedBy }) => ({
    what: label ?? show(path), tokens, lines, kind, scope,
    ...(label && kind === 'description' && { what: `${show(path)} (${label})` }),
    ...(importedBy && { importedBy: show(importedBy) }),
  }));
  const visible = (report.skills ?? []).filter((s) => !s.hidden);
  rows.push(...grouped(visible, 'skill'), ...grouped(report.agents ?? [], 'agent'));
  capListing(rows, visible, report.listingBudget);
  rows.sort((a, b) => b.tokens - a.tokens);

  const onDemand = [
    ...report.demand.map(({ path, tokens, lines, note }) => ({ what: show(path), tokens, lines, note })),
    ...(report.skills ?? []).map((s) => ({ what: `skill ${s.name}`, tokens: s.bodyTokens, lines: s.lines, note: s.hidden ? 'only when you start it' : 'when used' })),
    ...(report.agents ?? []).map((a) => ({ what: `agent ${a.name}`, tokens: a.bodyTokens, lines: a.lines, note: 'in its own context' })),
  ].sort((a, b) => b.tokens - a.tokens);

  return {
    agent, dir, window, total: sum(rows), rows, onDemand,
    descriptions: [...visible.map((s) => ({ kind: 'skill', ...s })), ...(report.agents ?? []).map((a) => ({ kind: 'agent', ...a }))]
      .map(({ kind, name, scope, tokens }) => ({ kind, name, scope, tokens })).sort((a, b) => b.tokens - a.tokens),
    mcpServers: report.mcp ?? [], plugins: report.plugins ?? 0,
    advice: advise(report, show),
  };
}

function grouped(items, kind) {
  const groups = {};
  for (const item of items) (groups[item.scope] ??= []).push(item);
  return Object.entries(groups).map(([scope, members]) => ({
    what: `${members.length} ${kind} description${members.length > 1 ? 's' : ''} (${scope})`, tokens: sum(members), lines: null, kind: `${kind}s`, scope,
  }));
}

// Claude Code keeps every skill name but drops descriptions beyond the budget.
function capListing(rows, skills, budget) {
  const full = sum(skills);
  if (!(full > budget)) return;
  const kept = Math.max(budget, skills.reduce((total, s) => total + s.nameTokens, 0));
  for (const row of rows.filter((r) => r.kind === 'skills')) {
    row.fullTokens = row.tokens;
    row.tokens = Math.round((row.tokens * kept) / full);
  }
}

function displayPath(path, dir, home) {
  const inside = (base) => { const rel = relative(base, path); return rel && !rel.startsWith('..') && !/^[a-zA-Z]:|^[\\/]/.test(rel) ? rel : null; };
  const project = inside(dir);
  const shown = project ?? (inside(home) ? `~/${inside(home)}` : path);
  return shown.replace(/\\/g, '/');
}
