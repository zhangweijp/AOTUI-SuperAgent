import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';

const root = realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const {values} = parseArgs({options:{manifest:{type:'string'},out:{type:'string'},'store-dir':{type:'string'}}});
if (!values.manifest || !values.out || !isAbsolute(values.out)) throw new Error('Supply --manifest <release-manifest.json> and --out <new absolute directory>.');
const out=resolve(values.out), dir=dirname(realpathSync(values.manifest));
if(out===root || out.startsWith(root+sep) || existsSync(out)) throw new Error('Use a new, isolated directory outside the product repository.');
const manifest=JSON.parse(readFileSync(values.manifest));
if (manifest.status !== 'pass') throw new Error('A completed, passing platform build and consumer manifest is required.');
const packages=['core','sdk','runtime','agent-driver','agent-driver-adapter'];
const candidates={};
for (const name of packages) {
  const a=manifest.builds['build-a'][name], b=manifest.builds['build-b'][name];
  if (!a || !b || a.version!==b.version || a.sha256!==b.sha256 || a.payload.sha256!==b.payload.sha256) throw new Error('No matching independent builds for '+name);
  const tar=join(dir,'artifacts',basename(a.tar));
  if(createHash('sha256').update(readFileSync(tar)).digest('hex')!==a.sha256) throw new Error('Candidate bytes differ from signed-off input for '+name);
  candidates[a.name]='file:'+tar;
}
mkdirSync(out,{recursive:true,mode:0o700});
const exclude = new Set(['node_modules','dist','out','release','coverage','.cache','.tmp','.git','__pycache__']);
for (const name of ['LICENSE','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','patches','apps','super-agent-host','scripts']) {
  cpSync(join(root,name),join(out,name),{recursive:true,filter:path=>{
    const file=basename(path);
    return !exclude.has(file) && !/^\.env(?:\.|$)/.test(file) && !file.endsWith('.tsbuildinfo') && !file.endsWith('.sqlite');
  }});
}
const file=join(out,'package.json'), pkg=JSON.parse(readFileSync(file));
Object.assign(pkg.pnpm.overrides,candidates);
writeFileSync(file,JSON.stringify(pkg,null,2)+'\n');
const args=values['store-dir']?['--store-dir',realpathSync(values['store-dir'])]:[];
const env={...Object.fromEntries(['PATH','HOME','TMPDIR','LANG','CI','COREPACK_HOME'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[])),CI:'true'};
execFileSync('pnpm',[...args,'install','--no-frozen-lockfile','--prefer-offline'],{cwd:out,env,stdio:'inherit'});
execFileSync('pnpm',[...args,'install','--frozen-lockfile','--offline'],{cwd:out,env,stdio:'inherit'});
execFileSync('pnpm',['run','build'],{cwd:out,env,stdio:'inherit'});
