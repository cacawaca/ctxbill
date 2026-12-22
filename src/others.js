import { basename, dirname, join } from 'node:path';
import { ancestors, gitRoot, isFile, readText, walk, walkProject } from './files.js';
import { estimateTokens, parseFrontmatter } from './text.js';

const CODEX_LIMIT = 32 * 1024; // project_doc_max_bytes

/** https://learn.chatgpt.com/docs/agent-configuration/agents-md: one file per folder, from the Git root down. */
export function collectCodex({ dir, home, projectOnly }, loader) {
  const root = gitRoot(dir);
  const folders = [...(projectOnly ? [] : [process.env.CODEX_HOME ?? join(home, '.codex')]), ...(root ? ancestors(dir, root) : [dir])];
  const start = folders.flatMap((folder, i) => {
    const file = ['AGENTS.override.md', 'AGENTS.md'].map((name) => join(folder, name)).find((path) => isFile(path) && readText(path)?.trim());
    const scope = i === 0 && !projectOnly ? 'user' : folder === dir ? 'project' : 'parent';
    return file ? loader.load(file, { kind: 'instructions', scope, comments: true, imports: false }) : [];
  });
  const bytes = start.filter((item) => item.scope !== 'user').reduce((sum, item) => sum + Buffer.byteLength(item.content), 0);
  return { agent: 'codex', start, demand: [], overLimit: bytes > CODEX_LIMIT ? { bytes, limit: CODEX_LIMIT } : null };
}

/** https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md */
export function collectGemini({ dir, home, projectOnly }, loader) {
  const options = { kind: 'instructions', comments: true };
  const start = projectOnly ? [] : loader.load(join(home, '.gemini', 'GEMINI.md'), { ...options, scope: 'user' });
  for (const d of ancestors(dir, gitRoot(dir) ?? dir)) start.push(...loader.load(join(d, 'GEMINI.md'), { ...options, scope: d === dir ? 'project' : 'parent' }));
  const demand = walkProject(dir, (name) => name === 'GEMINI.md')
    .flatMap((path) => loader.load(path, { ...options, scope: 'nested', note: 'when files in that folder are opened' }));
  return { agent: 'gemini', start, demand };
}

/** https://cursor.com/docs/rules */
export function collectCursor({ dir }, loader) {
  const root = gitRoot(dir) ?? dir;
  const start = [];
  const demand = [];
  const ignored = [];
  const options = { kind: 'rule', scope: 'project', frontmatter: true, comments: true, imports: false };
  for (const path of walk(join(root, '.cursor', 'rules'), (name) => /\.mdc?$/.test(name))) {
    if (path.endsWith('.md')) { ignored.push(path); continue; }
    const { data } = parseFrontmatter(readText(path) ?? '');
    if (String(data.alwaysApply) === 'true') { start.push(...loader.load(path, options)); continue; }
    if (data.description && !data.globs?.length) {
      const content = `${basename(path, '.mdc')}: ${data.description}`;
      start.push({ path, label: 'description only', kind: 'description', scope: 'project', content: '', offset: 0, tokens: estimateTokens(content), lines: 1 });
    }
    demand.push(...loader.load(path, { ...options, note: data.globs?.length ? 'when a matching file is in context' : data.description ? 'when the agent asks for it' : 'only when mentioned' }));
  }
  for (const name of ['AGENTS.md', '.cursorrules']) start.push(...loader.load(join(root, name), { kind: 'instructions', scope: 'project', comments: true, imports: false }));
  return { agent: 'cursor', start, demand, ignored };
}

/** https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions */
export function collectCopilot({ dir }, loader) {
  const root = gitRoot(dir) ?? dir;
  const options = { scope: 'project', comments: true, imports: false };
  const start = loader.load(join(root, '.github', 'copilot-instructions.md'), { ...options, kind: 'instructions' });
  const demand = [];
  for (const path of walk(join(root, '.github', 'instructions'), (name) => name.endsWith('.instructions.md'))) {
    const { data } = parseFrontmatter(readText(path) ?? '');
    const always = ['**', '**/*'].includes(String(data.applyTo ?? ''));
    (always ? start : demand).push(...loader.load(path, { ...options, kind: 'rule', frontmatter: true, ...(!always && { note: 'when a matching file is in context' }) }));
  }
  const nearest = ancestors(dir, root).reverse().map((d) => join(d, 'AGENTS.md')).find(isFile);
  if (nearest) start.push(...loader.load(nearest, { ...options, kind: 'instructions', scope: dirname(nearest) === dir ? 'project' : 'parent' }));
  return { agent: 'copilot', start, demand };
}
