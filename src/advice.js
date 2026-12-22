import { estimateTokens } from './text.js';

const LONG_FILE = 200;           // lines; the target in the Claude Code memory docs
const AGENTS_WARNING = 15000;    // tokens; where Claude Code itself starts to warn
const LONG_DESCRIPTION = 60;     // tokens
const MIN_LETTERS = 40;          // shorter lines repeat by accident ("Run the tests.")
const MIN_REPEAT = 25;           // tokens; less is not worth an edit

const fmt = (n) => n.toLocaleString('en-US');

/** Lines of prose that appear more than once in the files loaded at start. */
export function findDuplicates(items) {
  const first = new Map();
  const repeats = [];
  for (const { path, content, offset } of items) {
    content.split('\n').forEach((line, i) => {
      const key = line.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if ((key.match(/\p{L}/gu)?.length ?? 0) < MIN_LETTERS) return;
      const at = { path, line: i + 1 + offset };
      if (first.has(key)) repeats.push({ ...at, original: first.get(key), text: line.trim(), tokens: estimateTokens(line.trim()) });
      else first.set(key, at);
    });
  }
  return repeats;
}

/** The headings that hold the most text, largest first. */
export function largestSections(content, count = 3) {
  const sections = [];
  let fenced = false;
  for (const line of content.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) sections.push({ title: heading[1], text: '' });
    if (sections.length) sections.at(-1).text += `${line}\n`;
  }
  return sections.map(({ title, text }) => ({ title, tokens: estimateTokens(text.trim()) }))
    .sort((a, b) => b.tokens - a.tokens).slice(0, count);
}

/** Concrete things to change, biggest saving first where a saving is known. */
export function advise(report, show) {
  const advice = [];
  const add = (message, saves = 0) => advice.push({ message, saves });
  const { start, demand, skills = [], agents = [] } = report;

  for (const item of start.filter((i) => i.lines > LONG_FILE && i.kind !== 'memory')) {
    const how = report.agent === 'claude'
      ? 'Move parts that matter for some files only into .claude/rules/ with a `paths:` field, and procedures into a skill. Splitting it into @imports saves nothing.'
      : 'Keep only what every session needs.';
    const sections = largestSections(item.content);
    const largest = sections.length > 1 ? ` Largest sections: ${sections.map((s) => `"${s.title}" ~${fmt(s.tokens)}`).join(', ')}.` : '';
    add(`${show(item.path)} has ${fmt(item.lines)} lines (~${fmt(item.tokens)} tokens). The Claude Code docs suggest under ${LONG_FILE}.${largest} ${how}`, item.tokens / 2);
  }

  const pairs = {};
  for (const dup of findDuplicates(start)) (pairs[`${dup.path}\0${dup.original.path}`] ??= []).push(dup);
  for (const dups of Object.values(pairs)) {
    const tokens = dups.reduce((sum, d) => sum + d.tokens, 0);
    if (tokens < MIN_REPEAT) continue;
    const where = dups.slice(0, 3).map((d) => `${show(d.path)}:${d.line} = ${show(d.original.path)}:${d.original.line}`).join(', ');
    add(`${dups.length} repeated line${dups.length > 1 ? 's' : ''} (~${fmt(tokens)} tokens): ${where}${dups.length > 3 ? ', ...' : ''}. Keep one copy.`, tokens);
  }

  const visible = skills.filter((s) => !s.hidden);
  const listing = visible.reduce((sum, s) => sum + s.tokens, 0);
  if (listing > report.listingBudget) {
    add(`Skill descriptions add up to ~${fmt(listing)} tokens, more than the ~${fmt(report.listingBudget)} Claude Code reserves for them (1% of the context window by default), so some descriptions are dropped and those skills may not trigger. Remove unused skills, shorten descriptions, or set \`disable-model-invocation: true\` on skills only you start.`, listing - report.listingBudget);
  }
  for (const s of visible.filter((x) => x.tooLong)) add(`The description of skill ${s.name} is ${fmt(s.chars)} characters; Claude Code cuts it at 1,536.`);

  const own = [...visible.map((s) => ({ ...s, what: 'skill' })), ...agents.map((a) => ({ ...a, what: 'agent' }))]
    .filter((x) => x.scope !== 'plugin' && x.tokens > LONG_DESCRIPTION * 3).sort((a, b) => b.tokens - a.tokens);
  if (own.length) add(`Long descriptions are paid for in every session: ${own.slice(0, 3).map((x) => `${x.what} ${x.name} (~${fmt(x.tokens)})`).join(', ')}. One or two sentences on when to use it are usually enough.`, own.reduce((sum, x) => sum + x.tokens - LONG_DESCRIPTION, 0));
  const agentTokens = agents.reduce((sum, a) => sum + a.tokens, 0);
  if (agentTokens > AGENTS_WARNING) add(`Agent descriptions total ~${fmt(agentTokens)} tokens; Claude Code warns above 15,000.`, agentTokens - AGENTS_WARNING);

  const memory = start.find((i) => i.kind === 'memory');
  if (memory?.cut) add('MEMORY.md is over its limit (200 lines or 25 KB), so the end of it is not loaded. Ask Claude to shorten the index.');
  if (report.ignoredAgents?.length) add(`${show(report.ignoredAgents[0])} is not read by Claude Code, because a CLAUDE.md exists. If Claude should follow it too, add \`@AGENTS.md\` to CLAUDE.md.`);
  if (report.overLimit) add(`AGENTS.md files total ${fmt(report.overLimit.bytes)} bytes; Codex stops adding files at ${fmt(report.overLimit.limit)} by default.`);
  if (report.ignored?.length) add(`Cursor ignores .md files in .cursor/rules, only .mdc counts: ${report.ignored.slice(0, 3).map(show).join(', ')}.`);
  for (const { from, target } of report.missing ?? []) add(`${show(from)} imports @${target}, which does not exist.`);
  for (const item of demand.filter((i) => i.tokens > 10000)) add(`${show(item.path)} is ~${fmt(item.tokens)} tokens whenever it loads.`);

  return advice.sort((a, b) => b.saves - a.saves).map(({ message, saves }) => ({ message, saves: Math.round(saves) }));
}
