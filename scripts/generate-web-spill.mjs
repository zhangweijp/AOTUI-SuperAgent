// Rebuild the pure retention/notice algorithms without requiring Cordis at runtime.
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
const root=resolve(process.argv[2]);
const {build}=createRequire(import.meta.url)(root+'/node_modules/.pnpm/esbuild@0.25.12/node_modules/esbuild');
await build({platform:'node',target:'node24',bundle:true,format:'esm',outfile:'super-agent-host/src/web/retention.mjs',
  banner:{js:'// Generated from DeepSeek Harness 9e7a095561 by scripts/generate-web-spill.mjs. MIT, see LICENSES.txt.'},
  alias:{'@deepseek-ai/dsh-output-retention':root+'/packages/util/output-retention/src/index.ts'},
  stdin:{resolveDir:root+'/packages/spill/spill-policy/src',contents:`
    export {retainContent} from './retention.ts';
    export {formatSpillNotice} from './notice.ts';`}});
