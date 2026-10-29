// Temp space for checks. Inside a sandbox request, temp files live in that sandbox's own private state folder
// (<slot>/.read_file_state/tmp): they count against the user's own slot space, are wiped together with the
// slot, and nothing else on the server (other users, or the RAM-backed /tmp with its per-user quota) can starve
// them. Outside the sandbox (Monster's own tools) the usual system temp folder is used.
import os from 'os';
import path from 'path';
import { mkdirSync } from 'fs';

export function tmpBase() {
  const slot = globalThis.__sandboxCtx?.getStore?.()?.slotDir;
  if (slot) {
    const d = path.join(slot, '.read_file_state', 'tmp');
    try { mkdirSync(d, { recursive: true }); return d; } catch { /* fall back to the system temp folder */ }
  }
  return os.tmpdir();
}
