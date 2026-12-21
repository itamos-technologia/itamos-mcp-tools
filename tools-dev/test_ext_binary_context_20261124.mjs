// External-binary detection only where a program is run (EXTBIN_CONTEXT_20261124).
import { detectExternalRefs } from '../tools/master-architect/lib/external_detect.js';
let pass = 0, fail = 0;
const bins = (c, l) => detectExternalRefs(c, l).filter(r => (r.kind || r.type) === 'binary').map(r => r.name || r.id || r.label || JSON.stringify(r));
const ok = (cond, msg, got) => { if (cond) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg, JSON.stringify(got)); } };
let b;
b = bins('#!/usr/bin/env python3\nfor node in d.get("x", []):\n    print(node)\n', 'python');
ok(b.length === 0, 'python: loop variable "node" and shebang are not binaries', b);
b = bins('import subprocess\nsubprocess.run(["python3", "x.py"])\nsubprocess.run("node server.js", shell=True)\n', 'python');
ok(b.includes('python3') && b.includes('node'), 'python: subprocess calls are binaries', b);
b = bins("const c = spawn('node', ['a.js']);\nconst node = tree.root;\n", 'javascript');
ok(b.length === 1 && b[0] === 'node', 'js: spawn(\'node\') yes, variable node no', b);
b = bins('#!/bin/bash\nset -e\npython3 tools/x.py "$A"\nls | sqlite3 db.sqlite\necho "node is a word here"\nsudo -E /usr/bin/ffmpeg -i a b\n', 'shell');
ok(b.includes('python3') && b.includes('sqlite3') && b.includes('ffmpeg') && !b.includes('node'), 'shell: command positions only', b);
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
