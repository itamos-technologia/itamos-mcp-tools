// Print the lines where the plain parse has ERROR / MISSING nodes, for a few files.
// Usage: node show_errors_20261119.mjs <file> [<file> ...]
import fs from 'node:fs';
const MA = '/tank/projects/mcp-sandbox-public/tools/master-architect/lib';
const { detectLanguage } = await import(`${MA}/registry.js`);
const seg = await import(`${MA}/segmenter.js`);
for (const f of process.argv.slice(2)) {
  const text = fs.readFileSync(f, 'utf8');
  const lines = text.split('\n');
  const det = detectLanguage(f);
  const tree = seg.getParser(det.language).parse(text);
  const hits = [];
  const walk = (n) => {
    if (n.type === 'ERROR' || n.isMissing) hits.push([n.startPosition.row, n.isMissing ? `MISSING ${n.type}` : 'ERROR']);
    if (n.hasError) for (const c of n.children) walk(c);
  };
  walk(tree.rootNode);
  console.log(`\n=== ${f.split('/repo/')[1]} (${det.language}): ${hits.length} errors`);
  for (const [r, k] of hits.slice(0, 6)) console.log(`  L${r + 1} ${k}: ${lines[r].trim().slice(0, 110)}`);
}
process.exit(0);
