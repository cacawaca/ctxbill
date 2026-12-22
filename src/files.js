import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { countLines, dropComments, estimateTokens, findImports, parseFrontmatter } from './text.js';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'vendor']);
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

export const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
export const isDir = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };

export function readText(path) {
  try {
    const text = readFileSync(path, 'utf8');
    return text.includes('\0') ? null : text;
  } catch { return null; }
}

export function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

export function list(dir) {
  try { return readdirSync(dir).sort(); } catch { return []; }
}

/** All files below `dir`, following symlinked folders once. */
export function walk(dir, accept, { skip = new Set(), limit = 20000 } = {}) {
  const found = [];
  const seen = new Set();
  let visited = 0;
  const visit = (current) => {
    if (visited++ > limit) return;
    let real;
    try { real = realpathSync(current); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    for (const name of list(current)) {
      const path = join(current, name);
      if (isDir(path)) { if (!skip.has(name)) visit(path); } else if (accept(name) && isFile(path)) found.push(path);
    }
  };
  if (isDir(dir)) visit(dir);
  return found;
}

export const walkProject = (dir, accept) => walk(dir, accept, { skip: SKIP });

/** The nearest folder at or above `dir` that holds `.git`, or null. */
export function gitRoot(dir) {
  for (let current = dir; ; current = dirname(current)) {
    if (existsSync(join(current, '.git'))) return current;
    if (dirname(current) === current) return null;
  }
}

/** `dir` and the folders above it, outermost first, without the filesystem root. */
export function ancestors(dir, stopAt = null) {
  const dirs = [];
  for (let current = dir; dirname(current) !== current; current = dirname(current)) {
    dirs.unshift(current);
    if (current === stopAt) break;
  }
  return dirs;
}

/** Loads instruction files, each real file once, with their `@imports`. */
export class Loader {
  constructor({ home, maxDepth = 4 }) {
    Object.assign(this, { home, maxDepth, seen: new Set(), missing: [] });
  }

  /** Returns one item per file loaded; an empty list if it is absent or already loaded. */
  load(path, { frontmatter = false, comments = false, imports = true, ...extra } = {}, depth = 0) {
    if (!isFile(path)) return [];
    const real = realpathSync(path);
    if (this.seen.has(real)) return [];
    const raw = readText(path);
    if (raw === null) return [];
    this.seen.add(real);
    // Blank lines stand in for removed frontmatter so that reported line numbers stay right.
    const body = frontmatter ? parseFrontmatter(raw).body : raw.replace(/^\uFEFF/, '');
    const offset = countLines(raw) - countLines(body);
    const content = comments ? body : dropComments(body);
    const items = [{ path, content, offset, tokens: estimateTokens(content.trim()), lines: countLines(raw), ...extra }];
    if (!imports || !content.trim()) return items;
    for (const target of findImports(content)) {
      const file = this.resolveImport(target, dirname(path));
      if (file && depth < this.maxDepth) items.push(...this.load(file, { comments, ...extra, importedBy: path }, depth + 1));
      else if (!file && /\.(?:md|mdc|txt)$/i.test(target)) this.missing.push({ from: path, target });
    }
    return items;
  }

  has(path) { return isFile(path) && this.seen.has(realpathSync(path)); }

  resolveImport(target, base) {
    const path = target.startsWith('~/') ? join(this.home, target.slice(2)) : isAbsolute(target) ? target : resolve(base, target);
    // "see @docs/style.md." - try the name as written first, then without the sentence's punctuation
    return [path, path.replace(/[.,;:!?)\]]+$/, '')].find((p) => isFile(p) && statSync(p).size <= MAX_IMPORT_BYTES) ?? null;
  }
}
