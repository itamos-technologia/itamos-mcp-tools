// Round-trip check: segmentFile() + the editor's prefix/children/suffix assembly must give back the file byte for byte.
// usage: node test_roundtrip_20261124.mjs <language> <file> [...]
import fs from 'node:fs';
import { segmentFile } from '../tools/master-architect/lib/segmenter.js';
const [lang, ...files] = process.argv.slice(2);
let bad = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const res = await segmentFile(f, src, lang);
  const segs = Array.isArray(res) ? res : (res.segments || []);
  // MODE=bytes: offsets as UTF-8 bytes; default: as JS string indexes (what the editor's buffer does)
  const buf = Buffer.from(src, 'utf8');
  const sl = process.env.MODE === 'bytes' ? (a, b) => buf.slice(a, b).toString('utf8') : (a, b) => src.slice(a, b);
  const parts = [];
  const emit = (s) => {
    if (s.children && s.children.length) {
      parts.push(sl(s.startByte, s.children[0].startByte));
      for (const c of s.children) emit(c);
      parts.push(sl(s.children[s.children.length - 1].endByte, s.endByte));
    } else parts.push(sl(s.startByte, s.endByte));
  };
  segs.forEach(emit);
  const out = parts.join('');
  if (out === src) { console.log(`OK    ${f} (${src.length} chars)`); continue; }
  bad++;
  let i = 0; while (i < out.length && out[i] === src[i]) i++;
  const line = src.slice(0, i).split('\n').length;
  console.log(`DRIFT ${f}: rebuilt ${out.length} vs file ${src.length} chars, first difference at line ${line}`);
  console.log(`   file:    ${JSON.stringify(src.slice(i, i + 70))}`);
  console.log(`   rebuilt: ${JSON.stringify(out.slice(i, i + 70))}`);
}
process.exit(bad ? 1 : 0);
