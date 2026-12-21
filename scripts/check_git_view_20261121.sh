#!/bin/bash
# GIT_VIEW_20261121: install the new git view over the old clone-progress view and check everything
set -e
cd /tank/projects/mcp-sandbox-public
mv ui/git-view.html ui/clone-progress.html
node --check sandbox_tools/git.js && echo "git.js syntax OK"
node --check sandbox_tools/lib/git_engine.js && echo "git_engine.js syntax OK"
python3 - <<'EOF'
import re
html = open('ui/clone-progress.html').read()
js = re.search(r'<script>(.*)</script>', html, re.S).group(1)
open('/tmp/git_view_check.js', 'w').write(js)
EOF
node --check /tmp/git_view_check.js && echo "view script syntax OK"
node --input-type=module -e "
const m = await import('/tank/projects/mcp-sandbox-public/sandbox_tools/git.js');
const t = m.default;
console.log('tool:', t.name, '| actions:', t.schema.action.options.join(','), '| view:', t._meta.ui.resourceUri);
const r = await t.handler({ action: 'progress' }, { sandboxDir: '/tmp' });
console.log('progress with no clone ->', r.content[0].text);
"
ls sandbox_tools/*.js
