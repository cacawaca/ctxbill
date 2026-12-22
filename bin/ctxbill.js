#!/usr/bin/env node
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { AGENTS, audit } from '../src/index.js';

const USAGE = `ctxbill - what a coding agent loads before you type anything

Usage:
  ctxbill [project folder]    list instruction files, skills and agents with ~tokens

Options:
  --agent <name>     ${AGENTS.join(', ')} (default claude)
  --budget <n>       exit with 1 when the total is over n tokens
  --project-only     only files in the repository, nothing from your home folder (for CI)
  --window <n>       context window in tokens, for the percentage (default 200000)
  --all              do not shorten the lists; also list every skill and agent description
  --json             machine-readable output
  --version, --help

Token counts are estimates (4 ASCII characters per token, 2.5 for other
alphabets, 1 for CJK). Nothing is sent anywhere and no file is changed.

Exit codes: 0 ok, 1 over the budget, 2 bad usage.
`;

const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', cursor: 'Cursor', copilot: 'GitHub Copilot' };
const fmt = (n) => n.toLocaleString('en-US');

function fail(message) {
  console.error(message);
  return 2;
}

function positive(value) {
  const n = Number(String(value).replace(/_/g, ''));
  return Number.isInteger(n) && n > 0 ? n : null;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      agent: { type: 'string', default: 'claude' }, budget: { type: 'string' }, window: { type: 'string', default: '200000' },
      'project-only': { type: 'boolean' }, all: { type: 'boolean' }, json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) { process.stdout.write(USAGE); return 0; }
  if (values.version) { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version); return 0; }
  if (positionals.length > 1) return fail(`Expected one folder, got ${positionals.length}.\n\n${USAGE}`);
  if (!AGENTS.includes(values.agent)) return fail(`Unknown agent "${values.agent}". Use one of: ${AGENTS.join(', ')}.`);
  const window = positive(values.window);
  const budget = values.budget === undefined ? null : positive(values.budget);
  if (!window || (values.budget !== undefined && !budget)) return fail('--budget and --window must be positive whole numbers.');
  const dir = positionals[0] ?? '.';
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return fail(`Not a folder: ${dir}`);

  const options = { agent: values.agent, projectOnly: values['project-only'], window };
  const report = audit(dir, options);
  const over = budget !== null && report.total > budget;
  if (values.json) console.log(JSON.stringify({ ...report, budget, overBudget: over }, null, 2));
  else {
    print(report, values.all);
    printOthers(dir, options);
    if (budget !== null) console.log(over ? `\n✗ Over the budget of ${fmt(budget)} by ~${fmt(report.total - budget)} tokens.` : `\n✓ Within the budget of ${fmt(budget)}.`);
  }
  return over ? 1 : 0;
}

function table(rows, limit) {
  const shown = rows.slice(0, limit);
  const width = Math.max(7, ...rows.map((r) => fmt(r.tokens).length + 1));
  for (const row of shown) {
    const lines = row.lines ? `${fmt(row.lines)} lines` : '';
    const notes = [row.importedBy && `imported by ${row.importedBy}`, row.fullTokens && `cut from ~${fmt(row.fullTokens)} by the listing budget`, row.note].filter(Boolean).join(', ');
    console.log(`  ${`~${fmt(row.tokens)}`.padStart(width)}  ${lines.padStart(11)}  ${row.what}${notes ? `  (${notes})` : ''}`);
  }
  if (rows.length > shown.length) console.log(`  ${''.padStart(width)}  ${''.padStart(11)}  ...and ${rows.length - shown.length} more, ~${fmt(rows.slice(limit).reduce((t, r) => t + r.tokens, 0))} tokens (--all shows them)`);
  return width;
}

function print(report, all) {
  console.log(`${basename(report.dir)}: loaded by ${NAMES[report.agent]} before you type anything\n`);
  if (!report.rows.length) console.log('  Nothing found.');
  else {
    const width = table(report.rows, all ? Infinity : 15);
    console.log(`  ${'-'.repeat(width)}\n  ${`~${fmt(report.total)}`.padStart(width)}  tokens in total, ${((100 * report.total) / report.window).toFixed(1)}% of a ${fmt(report.window)} window`);
  }
  if (all && report.descriptions.length) {
    console.log('\nEvery description in the lists above');
    table(report.descriptions.map((d) => ({ what: `${d.kind} ${d.name}`, tokens: d.tokens, note: d.scope })), Infinity);
  }
  if (report.onDemand.length) {
    console.log('\nLoaded later, only when needed');
    table(report.onDemand, all ? Infinity : 5);
  }
  if (report.agent === 'claude') {
    const servers = report.mcpServers;
    const names = servers.slice(0, 6).map((s) => s.name).join(', ') + (servers.length > 6 ? ', ...' : '');
    console.log(`\nNot counted: the built-in system prompt and tools${servers.length ? `, and ${servers.length} MCP server${servers.length > 1 ? 's' : ''} (${names}): ${servers.length > 1 ? 'their' : 'its'} size is known only at run time` : ''}. /context in Claude Code shows the real numbers.`);
  }
  if (report.advice.length) {
    console.log('\nWhat to change');
    for (const { message } of report.advice.slice(0, all ? Infinity : 8)) console.log(`  - ${message}`);
    if (!all && report.advice.length > 8) console.log(`  ...and ${report.advice.length - 8} more (--all)`);
  }
}

// Another agent's files are worth a mention only if this project has some.
function printOthers(dir, options) {
  const others = AGENTS.filter((agent) => agent !== options.agent)
    .map((agent) => ({ agent, total: audit(dir, { ...options, agent, projectOnly: true }).total }))
    .filter(({ total }) => total > 0);
  if (others.length) console.log(`\nOther agents, project files only: ${others.map((o) => `${NAMES[o.agent]} ~${fmt(o.total)}`).join(', ')} (--agent <name> for details)`);
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? `${error.message}\n\n${USAGE}` : `ctxbill: ${error.message}`);
  process.exitCode = 2;
}
