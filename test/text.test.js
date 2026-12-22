import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropComments, estimateTokens, findImports, parseFrontmatter } from '../src/index.js';

test('estimateTokens: length based, dearer for other scripts, cheap whitespace', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('a'.repeat(400)), 100);
  assert.ok(estimateTokens('привет мир') > estimateTokens('hello worl'));
  assert.equal(estimateTokens('漢字漢字'), 4);
  assert.equal(estimateTokens('a\n\n\n\n\nb'), estimateTokens('a\nb'));
  assert.equal(estimateTokens('a\r\nb'), estimateTokens('a\nb'));
});

test('parseFrontmatter: the YAML shapes that skills and rules use', () => {
  const parse = (yaml) => parseFrontmatter(`---\n${yaml}\n---\nbody`).data;
  assert.equal(parse('description: Use when: something').description, 'Use when: something');
  assert.equal(parse('description: "a \\"b\\" c"').description, 'a "b" c');
  assert.equal(parse("description: 'it''s'").description, "it's");
  assert.equal(parse('description: >\n  one\n  two\nname: x').description, 'one two');
  assert.equal(parse('description: |-\n  one\n  two').description, 'one\ntwo');
  assert.equal(parse('description: one\n  two').description, 'one two');
  assert.deepEqual(parse('paths:\n  - "src/**"\n  - lib/**').paths, ['src/**', 'lib/**']);
  assert.deepEqual(parse('paths: ["a", b]').paths, ['a', 'b']);
  assert.equal(parse('flag: true # why').flag, 'true');
});

test('parseFrontmatter: BOM, CRLF, and text without frontmatter', () => {
  const { data, body } = parseFrontmatter('\uFEFF---\r\nname: x\r\n---\r\nbody\r\n');
  assert.deepEqual([data.name, body], ['x', 'body\r\n']);
  assert.deepEqual(parseFrontmatter('# Title\n---\nname: no\n---\n').data, {});
});

test('findImports: finds paths, not code, emails or handles inside words', () => {
  const text = [
    'See @README.md and @docs/a.md#usage.', '- @~/.claude/me.md', '@Design\\ Docs/api.md',
    '`@skip.md` and ``@skip`2.md``', '```sh', '@fenced.md', '```', 'mail me@example.com', '  ~~~', '@tilde.md', '  ~~~', '@../up.md',
  ].join('\n');
  assert.deepEqual(findImports(text), ['README.md', 'docs/a.md', '~/.claude/me.md', 'Design Docs/api.md', '../up.md']);
});

test('dropComments: removes block comments, keeps inline and fenced ones, keeps line numbers', () => {
  const text = 'a\n<!-- one\ntwo -->\nb <!-- inline -->\n```\n<!-- code -->\n```\n';
  const out = dropComments(text);
  assert.ok(!out.includes('one') && !out.includes('two'));
  assert.ok(out.includes('inline') && out.includes('code'));
  assert.equal(out.split('\n').length, text.split('\n').length);
});
