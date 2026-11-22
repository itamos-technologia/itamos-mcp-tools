// Long-chunk split test for the plain-text / markdown segmenter (patch text_split_long_20261122.py).
// For each case: segments rejoin to the exact input; every part <= 1800 real tokens (model tokenizer via the
// router); cuts at sentence ends (text) or line ends (code); no cut inside "e.g. the" or "3.14".
import { segmentFile } from '../lib/segmenter.js';
const URL = 'http://127.0.0.1:8091';
const tok = async (t) => (await (await fetch(URL + '/tokenize', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ content: t }) })).json()).tokens.length;

const en = ['The router reads how many tokens each server can hold and sends every request to the least loaded die.',
  'When one die stops answering, it is marked down for a while and the work goes to the other one.',
  'Embeddings turn text into vectors, e.g. the sandbox stores one vector per paragraph and compares them by cosine.',
  'A score of 3.14 is impossible for a cosine, which always stays between minus one and one.',
  'Long documents without blank lines used to become one giant segment that nobody could read in one go!',
  'Is that still a problem? Not after this change, because the block is cut at sentence ends.'];
const el = ['Ο δρομολογητής διαβάζει πόσα tokens χωράει κάθε διακομιστής και στέλνει κάθε αίτημα στον λιγότερο φορτωμένο.',
  'Όταν ένα τσιπ σταματήσει να απαντά, σημειώνεται ως εκτός λειτουργίας και η δουλειά πηγαίνει στο άλλο.',
  'Γιατί χρειάζεται αυτό; Επειδή τα μεγάλα κείμενα χωρίς κενές γραμμές γίνονταν ένα τεράστιο τμήμα.',
  'Τα διανύσματα συγκρίνονται με το συνημίτονο της γωνίας τους, που είναι πάντα μεταξύ μείον ένα και ένα.'];
const block = (sents, n) => Array.from({ length: n }, (_, i) => sents[i % sents.length]).join(' ');
const code = '```js\n' + Array.from({ length: 900 }, (_, i) => `const value_${i} = compute(${i}, "some string argument number ${i}");`).join('\n') + '\n```';

const cases = [
  ['english single line ~10k tok', 'plaintext', 'Intro paragraph that is short.\n\n' + block(en, 500) + '\n\nClosing paragraph.\n'],
  ['greek single line', 'plaintext', block(el, 300) + '\n'],
  ['markdown heading + solid block', 'markdown', '# Big section\n' + block(en, 300) + '\n\n## Next\nShort text here.\n'],
  ['code block 900 lines', 'markdown', 'Before the code.\n\n' + code + '\n'],
];
let fail = 0;
for (const [name, lang, content] of cases) {
  const { segments } = await segmentFile(`/tmp/x.${lang === 'markdown' ? 'md' : 'txt'}`, content, lang, null);
  const joined = segments.map((s) => content.slice(s.startByte, s.endByte)).join('');
  const parts = segments.filter((s) => s.kind !== 'whitespace' && s.kind !== 'gap');
  const issues = [];
  if (joined !== content) issues.push('REJOIN MISMATCH');
  let maxTok = 0, minSplit = Infinity;
  const toks = [];
  for (const s of parts) {
    const t = content.slice(s.startByte, s.endByte);
    const n = await tok(t); maxTok = Math.max(maxTok, n); toks.push(n);
    if (n > 1800) issues.push(`part over limit: ${n} tokens`);
  }
  // parts of a split (adjacent, no gap): all but the last should use most of the budget
  for (let i = 0; i + 1 < parts.length; i++) if (parts[i].endByte === parts[i + 1].startByte) minSplit = Math.min(minSplit, toks[i]);
  console.log(`   real tokens per part: ${toks.join(' ')}   smallest non-final split part: ${minSplit}`);
  // cut points: end of each part followed directly by the next part (no gap between them)
  const cuts = [];
  for (let i = 0; i + 1 < segments.length; i++) {
    const a = segments[i], b = segments[i + 1];
    if (a.kind === 'whitespace' || a.kind === 'gap' || b.kind === 'whitespace' || b.kind === 'gap') continue;
    if (a.endByte === b.startByte) cuts.push(content.slice(a.endByte - 12, a.endByte) + '|' + content.slice(b.startByte, b.startByte + 12));
  }
  for (const c of cuts) {
    const before = c.split('|')[0];
    if (lang !== 'markdown' || !name.startsWith('code')) {
      if (!/[.!?…;。]["'”’»)\]]*\s+$/u.test(before)) issues.push(`cut not at sentence end: ${JSON.stringify(c)}`);
      if (/e\.g\.\s+$/.test(before) || /3\.$/.test(before)) issues.push(`cut inside abbreviation/number: ${JSON.stringify(c)}`);
    } else if (!before.endsWith('\n')) issues.push(`code cut not at line end: ${JSON.stringify(c)}`);
  }
  if (issues.length) fail++;
  console.log(`\n== ${name}: ${parts.length} segments, max ${maxTok} tokens, ${cuts.length} cuts, ${issues.length ? 'FAIL' : 'ok'}`);
  for (const s of parts.slice(0, 6)) console.log(`   ${s.kind.padEnd(10)} lines ${s.startLine}-${s.endLine} ${s._needsAiTitle ? '[title]' : '       '} ${s.name.slice(0, 60)}`);
  for (const c of cuts.slice(0, 3)) console.log('   cut: ' + JSON.stringify(c));
  for (const i of issues.slice(0, 5)) console.log('   ! ' + i);
}
console.log(fail ? `\n${fail} case(s) FAILED` : '\nALL OK');
process.exit(fail ? 1 : 0);
