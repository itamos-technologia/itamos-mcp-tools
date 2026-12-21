// Offline checks for the lazy text indexing change (2026-11-24).
import { detectLanguage, knownByName } from '../tools/master-architect/lib/registry.js';
import { textLangOf } from '../tools/master-architect/lib/text_index.js';

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};

eq('CMakeLists.txt by name', detectLanguage('/x/src/CMakeLists.txt'), { kind: 'opaque', language: 'cmake', isBinary: false });
eq('cmakelists.txt any case', knownByName('/x/cmakelists.TXT'), { language: 'cmake' });
eq('.cmake extension', detectLanguage('/x/FindHIP.cmake'), { kind: 'opaque', language: 'cmake', isBinary: false });
eq('notes.txt still text', detectLanguage('/x/notes.txt').language, 'text');
eq('README.md still markdown', detectLanguage('/x/README.md').language, 'markdown');
eq('cmake is not a text language', textLangOf('cmake'), null);
eq('text is a text language', textLangOf('text'), 'plaintext');
eq('nginx.conf unchanged', detectLanguage('/etc/nginx/nginx.conf').language, 'nginx');

// The sandbox read_file module must still load with its trimmed imports.
try {
  await import('../sandbox_tools/read_file.js');
  eq('sandbox read_file loads', true, true);
} catch (e) {
  eq('sandbox read_file loads', e.message, true);
}
console.log(fail ? `${fail} FAILED` : 'ALL PASS');
process.exit(fail ? 1 : 0);
