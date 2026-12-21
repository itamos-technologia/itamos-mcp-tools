import { z } from 'zod';
import engine from './lib/git_engine.js';
// GIT_JOBID_20261124: the card asks for its own clone by id

// GIT_BUSY_20261124: the git card's own progress poll. App-only (MCP Apps visibility "app"): hosts that follow the
// spec do not offer it to the model; it has no view of its own, so a call never draws a card.
export default {
  name: 'git_progress',
  _meta: { ui: { visibility: ['app'] } },
  description: 'Progress of the running clone, for the git progress card only. Do not call it: git reports busy until the clone is done.',
  schema: { jobId: z.string().optional().describe('id of the clone the card shows') },
  async handler(args, ctx) {
    return engine.handler({ action: 'job', jobId: args && args.jobId }, ctx);
  },
};
