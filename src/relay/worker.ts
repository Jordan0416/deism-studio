// Cloudflare Worker entry for the PC check relay (see relay.ts). Built into
// dist/relay-worker.js by scripts/build.mjs with the checker script inside.
import { handleRelay, type RelayEnv } from './relay';

declare const __CHECKER_PS1__: string;

export default {
  fetch(req: Request, env: RelayEnv): Promise<Response> {
    return handleRelay(req, env, __CHECKER_PS1__);
  },
};
