import { basename, dirname, join, relative, resolve } from 'node:path';
import { ancestors, gitRoot, isDir, isFile, list, readJson, readText, walk, walkProject } from './files.js';
import { countLines, estimateTokens, parseFrontmatter } from './text.js';

const MANAGED_DIR = { win32: 'C:\\Program Files\\ClaudeCode', darwin: '/Library/Application Support/ClaudeCode' };
const PROJECT_FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];
const MAX_DESCRIPTION = 1536; // characters of description + when_to_use kept per skill
const MEMORY_LINES = 200;
const MEMORY_BYTES = 25 * 1024;

export const managedDir = (platform = process.platform) => MANAGED_DIR[platform] ?? '/etc/claude-code';

/**
 * What Claude Code loads at session start for `dir`, following
 * https://code.claude.com/docs/en/memory and /skills.
 */
export function collectClaude({ dir, home, configDir, managed, projectOnly, window }, loader) {
  const root = gitRoot(dir);
  const settings = readSettings({ dir, root, configDir, projectOnly });
  const excluded = excludeMatcher(settings.claudeMdExcludes);
  const start = [];
  const demand = [];
  const load = (path, options) => { if (!excluded(path)) start.push(...loader.load(path, options)); };
  const loadRules = (rulesDir, scope) => {
    for (const path of walk(rulesDir, (name) => name.endsWith('.md'))) {
      if (excluded(path)) continue;
      const { data } = parseFrontmatter(readText(path) ?? '');
      const conditional = Boolean(data.paths?.length);
      (conditional ? demand : start).push(...loader.load(path, {
        frontmatter: true, kind: 'rule', scope, ...(conditional && { note: 'when a matching file is opened' }),
      }));
    }
  };

  if (!projectOnly) {
    start.push(...loader.load(join(managed, 'CLAUDE.md'), { kind: 'instructions', scope: 'managed' }));
    load(join(configDir, 'CLAUDE.md'), { kind: 'instructions', scope: 'user' });
    loadRules(join(configDir, 'rules'), 'user');
  }

  const dirs = ancestors(dir, projectOnly ? root ?? dir : null);
  const userFile = join(configDir, 'CLAUDE.md');
  const hasClaudeMd = dirs.some((d) => PROJECT_FILES.some((name) => isFile(join(d, name)) && join(d, name) !== userFile));
  const mode = settings.instructionFiles ?? 'claude-md-or-agents-md';
  const useClaude = mode !== 'managed-only';
  const useAgents = mode === 'claude-md-and-agents-md' || (mode === 'claude-md-or-agents-md' && !hasClaudeMd);
  const ignoredAgents = [];
  for (const d of dirs) {
    const scope = d === dir ? 'project' : 'parent';
    if (useClaude) {
      load(join(d, PROJECT_FILES[0]), { kind: 'instructions', scope });
      load(join(d, PROJECT_FILES[1]), { kind: 'instructions', scope });
      if (join(d, '.claude') !== configDir) loadRules(join(d, '.claude', 'rules'), scope);
      load(join(d, PROJECT_FILES[2]), { kind: 'instructions', scope });
    }
    for (const path of [join(d, 'AGENTS.md'), join(d, '.claude', 'AGENTS.md')].filter(isFile)) {
      if (useAgents) load(path, { kind: 'instructions', scope });
      else ignoredAgents.push(path);
    }
  }
  if (!projectOnly && settings.autoMemoryEnabled !== false) start.push(...loadMemory(settings, root ?? dir, { home, configDir }));

  const loaded = new Set(start.map((item) => item.content.trim()));
  const names = useAgents ? ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'] : ['CLAUDE.md', 'CLAUDE.local.md'];
  for (const path of walkProject(dir, (name) => names.includes(name))) {
    if (!excluded(path)) demand.push(...loader.load(path, { kind: 'instructions', scope: 'nested', note: 'when files in that folder are opened' }));
  }

  const plugins = projectOnly ? [] : enabledPlugins(settings.enabledPlugins, { configDir, dir, root });
  const repoDirs = ancestors(dir, root ?? dir);
  const sources = [
    ...(projectOnly ? [] : [{ scope: 'managed', base: join(managed, '.claude') }, { scope: 'user', base: configDir }]),
    ...repoDirs.map((d) => ({ scope: 'project', base: join(d, '.claude') })).reverse().filter((s) => s.base !== configDir),
  ];
  const skills = collectSkills(sources, plugins, settings);
  const agents = collectAgents(sources, plugins);
  const budget = Math.floor(window * (settings.skillListingBudgetFraction ?? 0.01));
  return {
    agent: 'claude', start, demand, skills, agents, plugins: plugins.length, listingBudget: budget,
    // A copy of a CLAUDE.md, or a file it imports, is not missed.
    ignoredAgents: ignoredAgents.filter((path) => !loader.has(path) && !loaded.has(readText(path)?.trim())),
    mcp: collectMcp({ dir, root, home, configDir, projectOnly, plugins }),
  };
}

function readSettings({ dir, root, configDir, projectOnly }) {
  const files = [
    ...(projectOnly ? [] : [join(configDir, 'settings.json')]),
    ...[...new Set([root ?? dir, dir])].flatMap((d) => [join(d, '.claude', 'settings.json'), ...(projectOnly ? [] : [join(d, '.claude', 'settings.local.json')])]),
  ];
  const merged = { claudeMdExcludes: [], enabledPlugins: {}, skillOverrides: {} };
  for (const file of files) {
    const settings = readJson(file);
    if (!settings || typeof settings !== 'object') continue;
    if (Array.isArray(settings.claudeMdExcludes)) merged.claudeMdExcludes.push(...settings.claudeMdExcludes);
    Object.assign(merged.enabledPlugins, settings.enabledPlugins);
    Object.assign(merged.skillOverrides, settings.skillOverrides);
    for (const key of ['autoMemoryEnabled', 'autoMemoryDirectory', 'skillListingBudgetFraction', 'skillListingMaxDescChars']) {
      if (settings[key] !== undefined) merged[key] = settings[key];
    }
    // Only honoured in user settings, never from a repository.
    if (dirname(file) === configDir) {
      const options = settings.pluginConfigs?.['cc-plugin-agents-md@builtin'] ?? settings.pluginConfigs?.['agents-md@builtin'];
      merged.instructionFiles = options?.options?.instructionFiles;
    }
  }
  return merged;
}

function excludeMatcher(globs) {
  const patterns = globs.filter((g) => typeof g === 'string').map((glob) => new RegExp(`^${glob.replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m])}$`));
  return (path) => patterns.some((re) => re.test(path.replace(/\\/g, '/')));
}

// Claude Code cuts names over 200 characters and adds a hash that we do not know.
function projectFolder(projectRoot, configDir) {
  const slug = projectRoot.replace(/[^a-zA-Z0-9]/g, '-');
  return slug.length <= 200 ? slug : list(join(configDir, 'projects')).find((name) => name.startsWith(slug.slice(0, 200))) ?? slug;
}

function loadMemory(settings, projectRoot, { home, configDir }) {
  const custom = settings.autoMemoryDirectory;
  const dir = custom ? custom.replace(/^~(?=[\\/])/, home) : join(configDir, 'projects', projectFolder(projectRoot, configDir), 'memory');
  const path = join(dir, 'MEMORY.md');
  const text = readText(path);
  if (!text) return [];
  const content = Buffer.from(text.split('\n').slice(0, MEMORY_LINES).join('\n')).subarray(0, MEMORY_BYTES).toString('utf8');
  return [{ path, label: 'auto memory (MEMORY.md)', kind: 'memory', scope: 'user', content, offset: 0, tokens: estimateTokens(content), lines: countLines(text), cut: content.length < text.length }];
}

function enabledPlugins(enabled, { configDir, dir, root }) {
  const installed = readJson(join(process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR ?? join(configDir, 'plugins'), 'installed_plugins.json'))?.plugins ?? {};
  return Object.entries(enabled).filter(([, on]) => on === true).flatMap(([id]) => {
    const installs = [installed[id] ?? []].flat();
    const install = installs.find((i) => i.projectPath && [dir, root].includes(resolve(i.projectPath))) ?? installs.find((i) => !i.projectPath);
    if (!install?.installPath || !isDir(install.installPath)) return [];
    const base = install.installPath;
    return [{ id, name: id.split('@')[0], base, manifest: readJson(join(base, '.claude-plugin', 'plugin.json')) ?? {} }];
  });
}

const paths = (value) => [value].flat().filter((v) => typeof v === 'string');
const markdown = (dir) => walk(dir, (name) => name.endsWith('.md'));
const skillsIn = (dir) => list(dir).flatMap((name) => (name === 'synced' ? skillsIn(join(dir, name)) : [join(dir, name, 'SKILL.md')])).filter(isFile);

function collectSkills(sources, plugins, settings) {
  const cap = settings.skillListingMaxDescChars ?? MAX_DESCRIPTION;
  const skills = new Map(); // the first source wins, as in Claude Code: managed, user, project
  const add = (path, scope, name, override) => {
    const text = readText(path);
    if (text === null) return;
    const { data, body } = parseFrontmatter(text);
    const id = name ?? data.name ?? basename(dirname(path));
    if (skills.has(id)) return;
    const hidden = String(data['disable-model-invocation']) === 'true' || ['off', 'user-invocable-only'].includes(override);
    const described = [data.description, data.when_to_use].filter(Boolean).join(' ') || firstLine(body);
    const shown = override === 'name-only' ? '' : described.slice(0, cap);
    skills.set(id, {
      name: id, path, scope, hidden, chars: described.length, tooLong: described.length > cap,
      nameTokens: hidden ? 0 : estimateTokens(`- ${id}`),
      tokens: hidden ? 0 : estimateTokens(`- ${id}: ${shown}\n`),
      bodyTokens: estimateTokens(body), lines: countLines(text),
    });
  };
  const commandName = (dir, path) => relative(dir, path).replace(/\.md$/, '').replace(/[\\/]/g, ':');

  for (const { base, scope } of sources) {
    for (const path of skillsIn(join(base, 'skills'))) add(path, scope, undefined, settings.skillOverrides[basename(dirname(path))]);
  }
  for (const { base, scope } of sources) {
    for (const path of markdown(join(base, 'commands'))) {
      const name = commandName(join(base, 'commands'), path);
      add(path, scope, name, settings.skillOverrides[name]);
    }
  }
  for (const { name: plugin, base, manifest } of plugins) {
    const roots = [join(base, 'skills'), ...paths(manifest.skills).map((p) => join(base, p))];
    const files = new Set(roots.flatMap((dir) => [join(dir, 'SKILL.md'), ...skillsIn(dir)]).concat(join(base, 'SKILL.md')).filter(isFile));
    for (const path of files) add(path, 'plugin', `${plugin}:${dirname(path) === base ? plugin : basename(dirname(path))}`);
    const commands = manifest.commands === undefined ? ['commands'] : paths(manifest.commands);
    for (const target of commands.map((p) => join(base, p))) {
      for (const path of isFile(target) ? [target] : markdown(target)) {
        add(path, 'plugin', `${plugin}:${isFile(target) ? basename(path, '.md') : commandName(target, path)}`);
      }
    }
  }
  return [...skills.values()];
}

const firstLine = (body) => body.split('\n').map((l) => l.trim()).find(Boolean) ?? '';

function collectAgents(sources, plugins) {
  const agents = new Map();
  const add = (path, scope, prefix = '') => {
    const text = readText(path);
    const { data, body } = parseFrontmatter(text ?? '');
    if (!data.name || !data.description) return; // Claude Code skips these files
    const id = prefix + data.name;
    if (agents.has(id)) return;
    agents.set(id, {
      name: id, path, scope, tokens: estimateTokens(`- ${id}: ${data.description}\n`),
      bodyTokens: estimateTokens(body), lines: countLines(text),
    });
  };
  // Project agents win over user agents, unlike skills.
  const rank = { managed: 0, project: 1, user: 2 };
  for (const { base, scope } of [...sources].sort((a, b) => rank[a.scope] - rank[b.scope])) {
    for (const path of markdown(join(base, 'agents'))) add(path, scope);
  }
  for (const { name, base, manifest } of plugins) {
    const files = manifest.agents === undefined ? markdown(join(base, 'agents')) : paths(manifest.agents).map((p) => join(base, p)).filter(isFile);
    for (const path of files) add(path, 'plugin', `${name}:`);
  }
  return [...agents.values()];
}

function collectMcp({ dir, root, home, configDir, projectOnly, plugins }) {
  const servers = new Map();
  const add = (config, scope) => {
    for (const name of Object.keys(config && typeof config === 'object' ? config : {})) if (!servers.has(name)) servers.set(name, { name, scope });
  };
  for (const d of new Set([dir, root ?? dir])) add(readJson(join(d, '.mcp.json'))?.mcpServers, 'project');
  if (!projectOnly) {
    const state = readJson(configDir === join(home, '.claude') ? join(home, '.claude.json') : join(configDir, '.claude.json')) ?? {};
    const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
    const project = Object.entries(state.projects ?? {}).find(([path]) => same(path, dir) || (root && same(path, root)))?.[1];
    add(project?.mcpServers, 'local');
    add(state.mcpServers, 'user');
    for (const { base, manifest } of plugins) {
      const file = readJson(join(base, '.mcp.json'));
      add(file?.mcpServers ?? file, 'plugin');
      add(typeof manifest.mcpServers === 'string' ? readJson(join(base, manifest.mcpServers))?.mcpServers : manifest.mcpServers, 'plugin');
    }
    for (const name of project?.disabledMcpServers ?? []) servers.delete(name);
  }
  return [...servers.values()];
}
