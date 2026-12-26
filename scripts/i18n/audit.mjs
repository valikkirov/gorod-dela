// Audit runtime literal L/tr keys (unlike scan.mjs, never rewrites sources).
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from '@babel/parser';
const root = new URL('../../', import.meta.url).pathname;
const parseTS = file => parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['typescript', 'topLevelAwait'] });
const norm = text => text.replace(/\u00a0/g, ' ');
const cyr = /[А-Яа-яЁё]/;
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const [k,v] of Object.entries(node)) {
    if (['loc','leadingComments','trailingComments','innerComments','extra'].includes(k)) continue;
    if (Array.isArray(v)) v.forEach(n => walk(n,visit)); else walk(v,visit);
  }
}
function files(dir) {
  return readdirSync(dir, {withFileTypes:true}).flatMap(f => f.isDirectory() ? files(join(dir,f.name)) : f.name.endsWith('.ts') ? [join(dir,f.name)] : []);
}
const dictionary = new Map(), keys = new Map(), issues = [];
walk(parseTS(join(root,'src/i18n/en.ts')), n => {
  if (n.type === 'ObjectProperty' && n.key.type === 'StringLiteral' && n.value.type === 'StringLiteral') dictionary.set(norm(n.key.value),n.value.value);
});
// English does not inflect these verbs with Russian gender-specific endings.
const grammar = new Set(['{0} впервые {1}', '{0} стал{1} заходить реже', '{0} {1} {2} — {3} взял{4} {5}']);
const placeholders = s => [...s.matchAll(/\{(\d+)\}/g)].map(m=>m[1]).sort().join(',');
for (const file of files(join(root,'src'))) {
  const rel=relative(root,file);
  if (['src/i18n/en.ts','src/sim/i18n.ts','src/game/lang.ts'].includes(rel)) continue;
  walk(parseTS(file), n => {
    let key;
    if (n.type==='CallExpression' && n.callee.name==='L' && n.arguments[0]?.type==='StringLiteral') key=n.arguments[0].value;
    if (n.type==='TaggedTemplateExpression' && n.tag.name==='tr') key=n.quasi.quasis.map((q,i)=>q.value.cooked+(i<n.quasi.expressions.length?`{${i}}`:'')).join('');
    if (!key || !cyr.test(key)) return;
    key=norm(key);
    if (keys.has(key)) return;
    keys.set(key,`${rel}:${n.loc.start.line}`);
    const value=dictionary.get(key);
    if (value===undefined) issues.push([`Missing`,keys.get(key),key]);
    else if (!grammar.has(key) && placeholders(key)!==placeholders(value)) issues.push(['Placeholders',keys.get(key),key]);
  });
}
console.log(`Literal L/tr keys: ${keys.size}; issues: ${issues.length}; intentional grammar exceptions: ${grammar.size}`);
for (const issue of issues) console.error(...issue);
if (issues.length) process.exitCode=1;
