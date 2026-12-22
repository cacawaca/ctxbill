import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit, estimateTokens, largestSections } from '../src/index.js';

const BIN = fileURLToPath(new URL('../bin/ctxbill.js', import.meta.url));
const temp = [];
after(() => temp.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** Builds a home folder with a Git project inside, from { path: content }. */
function sandbox(files) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ctxbill-')));
  temp.push(home);
  mkdirSync(join(home, 'app', '.git'), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  const options = { home, configDir: join(home, '.claude'), managed: join(home, 'managed') };
  return { home, run: (extra = {}, dir = 'app') => audit(join(home, dir), { ...options, ...extra }) };
}
const names = (report) => report.rows.map((r) => r.what).sort();
const later = (report) => report.onDemand.map((r) => r.what).sort();
const skill = (description, extra = '') => `---\nname: x\ndescription: ${description}\n${extra}---\nThe body.\n`;

test('claude: user, parent, project and local files load once each', () => {
  const { run } = sandbox({
    '.claude/CLAUDE.md': 'user', '.claude/rules/style.md': 'user rule', 'managed/CLAUDE.md': 'policy',
    'app/CLAUDE.md': 'project', 'app/CLAUDE.local.md': 'local', 'app/web/CLAUDE.md': 'web', 'app/web/api/CLAUDE.md': 'nested',
  });
  // The home folder is a parent of the project, so ~/.claude/CLAUDE.md could be found twice.
  const report = run({}, 'app/web');
  assert.deepEqual(names(report), ['CLAUDE.md', '~/.claude/CLAUDE.md', '~/.claude/rules/style.md', '~/app/CLAUDE.local.md', '~/app/CLAUDE.md', '~/managed/CLAUDE.md']);
  assert.deepEqual(later(report), ['api/CLAUDE.md']);
  assert.equal(report.total, report.rows.reduce((sum, r) => sum + r.tokens, 0));
  assert.deepEqual(names(run({ projectOnly: true })), ['CLAUDE.local.md', 'CLAUDE.md']);
});

test('claude: AGENTS.md loads only when there is no CLAUDE.md, unless imported or configured', () => {
  assert.deepEqual(names(sandbox({ '.claude/CLAUDE.md': 'u', 'app/AGENTS.md': 'a' }).run()), ['AGENTS.md', '~/.claude/CLAUDE.md']);
  const both = sandbox({ 'app/CLAUDE.md': 'c', 'app/AGENTS.md': 'a' }).run();
  assert.deepEqual(names(both), ['CLAUDE.md']);
  assert.ok(both.advice.some((a) => a.message.includes('AGENTS.md is not read')));
  const imported = sandbox({ 'app/CLAUDE.md': '@AGENTS.md', 'app/AGENTS.md': 'a' }).run();
  assert.deepEqual(names(imported), ['AGENTS.md', 'CLAUDE.md']);
  for (const report of [imported, sandbox({ 'app/CLAUDE.md': 'same', 'app/AGENTS.md': 'same\n' }).run()]) {
    assert.ok(!report.advice.some((a) => a.message.includes('is not read')));
  }
  const configured = { pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } } } };
  assert.deepEqual(names(sandbox({ '.claude/settings.json': configured, 'app/CLAUDE.md': 'c', 'app/AGENTS.md': 'a' }).run()), ['AGENTS.md', 'CLAUDE.md']);
});

test('claude: imports follow cycles once, stop after four hops, and report missing files', () => {
  const { run } = sandbox({
    'app/CLAUDE.md': 'See @a.md, @gone.md and @someone', 'app/a.md': '@CLAUDE.md @docs/b.md', 'app/docs/b.md': '@c.md', 'app/docs/c.md': '@d.md', 'app/docs/d.md': '@e.md', 'app/docs/e.md': 'too deep',
  });
  const report = run();
  assert.deepEqual(names(report), ['CLAUDE.md', 'a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md']);
  const missing = report.advice.filter((a) => a.message.includes('does not exist'));
  assert.equal(missing.length, 1);
  assert.match(missing[0].message, /@gone\.md/);
});

test('claude: rules with `paths` wait for a matching file', () => {
  const report = sandbox({
    'app/.claude/rules/always.md': '---\ntitle: x\n---\nalways', 'app/.claude/rules/api/scoped.md': '---\npaths: ["src/**"]\n---\nscoped',
  }).run();
  assert.deepEqual(names(report), ['.claude/rules/always.md']);
  assert.deepEqual(later(report), ['.claude/rules/api/scoped.md']);
  assert.equal(report.total, estimateTokens('always')); // frontmatter is not sent
});

test('claude: only descriptions of skills and agents count; hidden skills cost nothing', () => {
  const body = 'x'.repeat(40000);
  const report = sandbox({
    'app/.claude/skills/one/SKILL.md': `${skill('Does one thing')}${body}`.replace('name: x', 'name: one'),
    'app/.claude/skills/two/SKILL.md': skill('Never listed', 'disable-model-invocation: true\n').replace('name: x', 'name: two'),
    'app/.claude/commands/go.md': 'Deploy it now', 'app/.claude/commands/one.md': 'shadowed by the skill',
    'app/.claude/agents/team/rev.md': `---\nname: rev\ndescription: Reviews\n---\n${body}`, 'app/.claude/agents/broken.md': '---\nname: nodesc\n---\nx',
  }).run();
  assert.deepEqual(report.descriptions.map((d) => d.name).sort(), ['go', 'one', 'rev']);
  assert.ok(report.total < 60, `got ${report.total}`);
  assert.ok(report.onDemand.find((r) => r.what === 'skill one').tokens >= 10000);
  assert.ok(report.onDemand.some((r) => r.what === 'skill two'));
});

test('claude: the skill listing is capped at 1% of the window, and long descriptions at 1,536 characters', () => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`app/.claude/skills/s${i}/SKILL.md`, skill('word '.repeat(400)).replace('name: x', `name: s${i}`)]));
  const { run } = sandbox(files);
  const small = run();
  assert.equal(small.total, 2000);
  assert.ok(small.advice.some((a) => a.message.includes('some descriptions are dropped')));
  const large = run({ window: 1_000_000 });
  assert.equal(large.total, 10000);
  assert.ok(large.rows[0].fullTokens <= 30 * (1536 / 4 + 10));
});

test('claude: enabled plugins add skills, agents and MCP servers; disabled ones do not', () => {
  const install = (name) => ({ [`${name}@m`]: [{ scope: 'user', installPath: '' }] });
  const box = sandbox({
    '.claude/settings.json': { enabledPlugins: { 'p@m': true, 'off@m': false } },
    'plug/p/.claude-plugin/plugin.json': { name: 'p' }, 'plug/p/skills/go/SKILL.md': skill('Goes'), 'plug/p/agents/a.md': '---\nname: a\ndescription: Acts\n---\n',
    'plug/p/.mcp.json': { mcpServers: { db: { command: 'x' } } }, 'plug/off/skills/no/SKILL.md': skill('No'),
    'app/.mcp.json': { mcpServers: { web: {} } }, '.claude.json': { mcpServers: { mine: {} } },
  });
  const plugins = { ...install('p'), ...install('off') };
  plugins['p@m'][0].installPath = join(box.home, 'plug/p');
  plugins['off@m'][0].installPath = join(box.home, 'plug/off');
  mkdirSync(join(box.home, '.claude/plugins'), { recursive: true });
  writeFileSync(join(box.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
  const report = box.run();
  assert.deepEqual(report.descriptions.map((d) => d.name).sort(), ['p:a', 'p:go']);
  assert.deepEqual(report.mcpServers.map((s) => s.name).sort(), ['db', 'mine', 'web']);
  assert.deepEqual(box.run({ projectOnly: true }).mcpServers.map((s) => s.name), ['web']);
});

test('claude: claudeMdExcludes and auto memory limits are respected', () => {
  const box = sandbox({
    '.claude/settings.json': { claudeMdExcludes: ['**/app/CLAUDE.md'] }, 'app/CLAUDE.md': 'big', 'app/web/CLAUDE.md': 'web',
  });
  const memory = join(box.home, '.claude/projects', join(box.home, 'app').replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, 'MEMORY.md'), 'note\n'.repeat(500));
  const report = box.run({}, 'app/web');
  assert.ok(!names(report).includes('~/app/CLAUDE.md'));
  const row = report.rows.find((r) => r.kind === 'memory');
  assert.equal(row.tokens, estimateTokens('note\n'.repeat(200).trimEnd()));
});

test('duplicates are found across files, with the right line numbers; short lines are not reported', () => {
  const line = 'Always write a regression test before you fix a bug in the payment code, and link the issue in the test name.';
  const report = sandbox({
    '.claude/CLAUDE.md': `# Mine\n\n- ${line}\nRun the tests.\n`, 'app/.claude/rules/r.md': `---\na: b\n---\nRun the tests.\n* **${line}**\n`,
  }).run();
  const dup = report.advice.filter((a) => a.message.includes('repeated line'));
  assert.equal(dup.length, 1);
  assert.match(dup[0].message, /^1 repeated line .*\.claude\/rules\/r\.md:5 = ~\/\.claude\/CLAUDE\.md:3\./);
});

test('long files get advice, files at the limit do not', () => {
  const report = sandbox({ 'app/CLAUDE.md': 'x\n'.repeat(200), 'app/.claude/rules/long.md': 'y\n'.repeat(201) }).run();
  const long = report.advice.filter((a) => a.message.includes('suggest under 200'));
  assert.equal(long.length, 1);
  assert.match(long[0].message, /long\.md has 201 lines/);
});

test('largestSections: ranks headings and ignores # inside code', () => {
  const text = `# A\nshort\n## B\n${'long text '.repeat(20)}\n\`\`\`sh\n# not a heading\n\`\`\`\n## C\nmiddle middle middle\n`;
  assert.deepEqual(largestSections(text).map((s) => s.title), ['B', 'C', 'A']);
});

test('codex: one file per folder from the Git root, override first', () => {
  const box = sandbox({ '.codex/AGENTS.md': 'u', 'AGENTS.md': 'outside the repo', 'app/AGENTS.md': 'a @CLAUDE.md', 'app/AGENTS.override.md': '', 'app/CLAUDE.md': 'c', 'app/web/AGENTS.md': 'x', 'app/web/AGENTS.override.md': 'o' });
  assert.deepEqual(names(box.run({ agent: 'codex' }, 'app/web')), ['AGENTS.override.md', '~/.codex/AGENTS.md', '~/app/AGENTS.md']);
});

test('cursor and copilot: always-on rules count, scoped rules wait', () => {
  const box = sandbox({
    'app/.cursor/rules/on.mdc': '---\nalwaysApply: true\n---\non', 'app/.cursor/rules/glob.mdc': '---\nglobs: src/**\nalwaysApply: false\n---\nglob',
    'app/.cursor/rules/ask.mdc': '---\ndescription: Database rules\nalwaysApply: false\n---\nask', 'app/.cursor/rules/note.md': 'ignored',
    'app/.github/copilot-instructions.md': 'c', 'app/.github/instructions/all.instructions.md': '---\napplyTo: "**"\n---\nall', 'app/.github/instructions/py.instructions.md': '---\napplyTo: "**/*.py"\n---\npy',
  });
  const cursor = box.run({ agent: 'cursor' });
  assert.deepEqual(names(cursor), ['.cursor/rules/ask.mdc (description only)', '.cursor/rules/on.mdc']);
  assert.deepEqual(later(cursor), ['.cursor/rules/ask.mdc', '.cursor/rules/glob.mdc']);
  assert.ok(cursor.advice.some((a) => a.message.includes('note.md')));
  const copilot = box.run({ agent: 'copilot' });
  assert.deepEqual(names(copilot), ['.github/copilot-instructions.md', '.github/instructions/all.instructions.md']);
  assert.deepEqual(later(copilot), ['.github/instructions/py.instructions.md']);
});

test('gemini: GEMINI.md with imports and nested files', () => {
  const report = sandbox({ '.gemini/GEMINI.md': 'g', 'app/GEMINI.md': '@./docs/x.md', 'app/docs/x.md': 'x', 'app/web/GEMINI.md': 'w', 'app/node_modules/p/GEMINI.md': 'no' }).run({ agent: 'gemini' });
  assert.deepEqual(names(report), ['GEMINI.md', 'docs/x.md', '~/.gemini/GEMINI.md']);
  assert.deepEqual(later(report), ['web/GEMINI.md']);
});

test('a folder symlinked into itself does not loop', (t) => {
  const box = sandbox({ 'app/.claude/rules/a.md': 'a' });
  try { symlinkSync(join(box.home, 'app/.claude/rules'), join(box.home, 'app/.claude/rules/self'), 'junction'); } catch { t.skip('symlinks not allowed here'); return; }
  assert.deepEqual(names(box.run()), ['.claude/rules/a.md']);
});

test('cli: exit codes and json', () => {
  const { home } = sandbox({ 'app/CLAUDE.md': 'word '.repeat(400) });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '' };
  delete env.CLAUDE_CONFIG_DIR;
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, cwd: join(home, 'app') });
  assert.equal(run().status, 0);
  assert.equal(run('--project-only', '--budget', '499').status, 1);
  assert.equal(run('--project-only', '--budget', '500').status, 0);
  assert.equal(JSON.parse(run('--project-only', '--json').stdout).total, 500);
  for (const args of [['--nope'], ['--budget', 'x'], ['--budget', '0'], ['--agent', 'x'], ['missing'], ['a', 'b']]) {
    const { status, stderr } = run(...args);
    assert.equal(status, 2, args.join(' '));
    assert.ok(stderr && !stderr.includes('    at '), args.join(' '));
  }
});
