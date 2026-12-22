/**
 * Rough token count without a tokenizer: 4 ASCII characters per token, 2.5 for
 * other alphabets (Cyrillic, Greek, accents), 1 for CJK. Indentation and blank
 * lines count once, as tokenizers merge runs of whitespace.
 */
export function estimateTokens(text) {
  let ascii = 0;
  let cjk = 0;
  let other = 0;
  for (const char of text.replace(/[ \t]{2,}/g, ' ').replace(/(?:\r?\n)+/g, '\n')) {
    const code = char.codePointAt(0);
    if (code < 0x80) ascii++;
    else if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) || code >= 0x20000) cjk++;
    else other++;
  }
  return Math.ceil(ascii / 4 + other / 2.5 + cjk);
}

export const countLines = (text) => (text ? text.replace(/\r?\n$/, '').split('\n').length : 0);

const unquote = (value) => {
  const quoted = /^(["'])([\s\S]*)\1$/.exec(value);
  if (!quoted) return value.replace(/\s+#.*$/, '');
  return quoted[1] === "'" ? quoted[2].replace(/''/g, "'") : quoted[2].replace(/\\(["\\])/g, '$1').replace(/\\n/g, '\n');
};

/**
 * Splits YAML frontmatter from the body and reads its top-level keys: scalars,
 * multi-line and block scalars, and lists. Enough for skills, agents and rules;
 * nested maps come back as text.
 */
export function parseFrontmatter(text) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { data: {}, body: text.replace(/^\uFEFF/, '') };
  const data = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const pair = /^([\w-]+):(?:[ \t]+(.*))?$/.exec(lines[i]);
    if (!pair) continue;
    const nested = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || /^- /.test(lines[i + 1]) || !lines[i + 1].trim())) nested.push(lines[++i]);
    data[pair[1]] = readValue((pair[2] ?? '').trim(), nested);
  }
  return { data, body: text.slice(match[0].length) };
}

function readValue(first, nested) {
  const rest = nested.map((line) => line.trim());
  const block = /^([|>])[+-]?\d*$/.exec(first);
  if (block) return rest.join(block[1] === '|' ? '\n' : ' ').trim();
  if (!first && rest.some((line) => line.startsWith('- '))) {
    return rest.filter((line) => line.startsWith('- ')).map((line) => unquote(line.slice(2).trim()));
  }
  if (/^\[.*\]$/.test(first)) return first.slice(1, -1).split(',').map((v) => unquote(v.trim())).filter(Boolean);
  return unquote([first, ...rest].filter(Boolean).join(' '));
}

const blank = (text) => text.replace(/[^\n]/g, ' ');
const FENCE = /^([ \t]*(?:[-*+] +|\d+[.)] +)?)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\2[`~]*[ \t]*$|(?![\s\S]))/gm;

/** Blanks out block-level HTML comments, which Claude Code does not send. Line numbers stay the same. */
export function dropComments(text) {
  const fences = [...text.matchAll(FENCE)].map((m) => [m.index, m.index + m[0].length]);
  return text.replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*$/gm, (match, at) => (
    fences.some(([start, end]) => at >= start && at < end) ? match : blank(match)));
}

/** Paths mentioned as `@path` outside code spans and fences, as Claude Code and Gemini CLI import them. */
export function findImports(text) {
  const prose = text.replace(FENCE, blank).replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, blank);
  const paths = [];
  for (const [, raw] of prose.matchAll(/(?:^|\s)@((?:\\ |[^\s\\])+)/g)) {
    const path = raw.replace(/\\ /g, ' ').replace(/#.*$/, '');
    if (/^(?:~\/|\.{0,2}\/|[\w.-])/.test(path)) paths.push(path);
  }
  return [...new Set(paths)];
}
