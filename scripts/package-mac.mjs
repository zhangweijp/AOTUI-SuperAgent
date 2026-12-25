import { execFileSync } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const {values} = parseArgs({options:{out:{type:'string'}}});
if (process.platform !== 'darwin' || process.versions.node.split('.')[0] !== '24') throw new Error('Package on macOS with the target architecture and Node 24.');
const output = resolve(values.out ?? join(root,'release','mac-'+process.arch+'-'+new Date().toISOString().replace(/[:.]/g,'-')));
mkdirSync(output,{recursive:true});
const name = 'AOTUI Super Agent';
const target = join(output,name+'.app');
if (existsSync(target)) throw new Error('The target .app already exists. Choose a new output directory.');
const build = mkdtempSync(join(output,'.pack-'));
const app = join(build,name+'.app');
const frontend = join(root,'apps/human-console'), host = join(root,'super-agent-host');
const readJson = path => JSON.parse(readFileSync(path,'utf8'));
const json = (path,value) => writeFileSync(path,JSON.stringify(value,null,2)+'\n');
const run = (bin,args,opts={}) => execFileSync(bin,args,{stdio:'inherit',...opts});
const copy = (from,to) => {mkdirSync(dirname(to),{recursive:true}); cpSync(from,to,{recursive:true,mode:constants.COPYFILE_FICLONE});};

function dependency(from,name) {
  if (!/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name)) throw new Error('Invalid package dependency.');
  for (let here=from; ; here=dirname(here)) {
    const folder=join(here,'node_modules',name);
    if (existsSync(join(folder,'package.json'))) return realpathSync(folder);
    if (dirname(here) === here) return;
  }
}

function packageDependencies(source,destination) {
  const placed=new Map();
  const store=join(destination,'node_modules','.packages');
  mkdirSync(store,{recursive:true});
  function linkModules(from,to) {
    const pkg=readJson(join(from,'package.json'));
    const optional={...pkg.optionalDependencies,...Object.fromEntries(Object.entries(pkg.peerDependenciesMeta??{}).filter(([,v])=>v.optional))};
    for (const name of new Set([...Object.keys(pkg.dependencies??{}),...Object.keys(pkg.peerDependencies??{}),...Object.keys(pkg.optionalDependencies??{})])) {
      // Electron provides its own built-ins, including the electron module.
      if (name==='electron' && source===frontend) continue;
      const loc=dependency(from,name);
      if (!loc) {if (Object.hasOwn(optional,name)) continue; throw new Error('Missing installed dependency '+name+' for '+pkg.name);}
      let installed=placed.get(loc);
      if (!installed) {
        const manifest=readJson(join(loc,'package.json'));
        installed=join(store,String(placed.size+1),'node_modules',manifest.name);
        placed.set(loc,installed);
        mkdirSync(installed,{recursive:true});
        if (['@aotui/system-memory','@aotui/office-app'].includes(manifest.name)) {
          for (const file of ['package.json','dist','aoapp.json']) copy(join(loc,file),join(installed,file));
        } else {
          cpSync(loc,installed,{recursive:true,mode:constants.COPYFILE_FICLONE,filter:path=>{
            const part=basename(path);
            return path===loc || !['node_modules','.git','.tmp','.cache','coverage'].includes(part) && !/^\.env(?:\.|$)/.test(part);
          }});
        }
        linkModules(loc,installed);
      }
      const link=join(to,'node_modules',name);
      mkdirSync(dirname(link),{recursive:true}); symlinkSync(relative(dirname(link),installed),link);
    }
  }
  linkModules(source,destination);
}

try {
  const executable=createRequire(join(frontend,'package.json'))('electron');
  const dist=dirname(dirname(dirname(dirname(executable))));
  if (!existsSync(join(dist,'Electron.app'))) throw new Error('Could not resolve the installed Electron app bundle.');
  run('/usr/bin/ditto',[join(dist,'Electron.app'),app]);
  const contents=join(app,'Contents'), resources=join(contents,'Resources');
  const bundle=join(resources,'app'), backend=join(resources,'backend');
  rmSync(join(resources,'default_app.asar'),{force:true});
  for (const file of ['LICENSE','LICENSES.chromium.html']) copy(join(dist,file),join(resources,'licenses/electron',file));
  copy(join(root,'LICENSE'),join(resources,'licenses/AOTUI-SuperAgent/LICENSE'));
  copy(join(frontend,'src/renderer/features/onboarding/DeepSeek.LICENSE'),join(resources,'licenses/deepseek-harness/LICENSE'));
  copy(join(host,'src/model/pi-ai.LICENSE'),join(resources,'licenses/pi-ai/LICENSE'));
  for (const file of ['OFL.txt','PROVENANCE.md']) {
    const src = join(frontend,'src/renderer/assets/fonts',file);
    if (existsSync(src)) copy(src,join(resources,'licenses/geist',file));
  }
  const ui=readJson(join(frontend,'package.json'));
  copy(join(frontend,'out'),join(bundle,'out'));
  json(join(bundle,'package.json'),{name:'aotui-super-agent',productName:name,version:ui.version,type:'module',main:'./out/main/index.js'});
  packageDependencies(frontend,bundle);
  copy(join(host,'src'),join(backend,'super-agent-host/src'));
  copy(join(host,'package.json'),join(backend,'super-agent-host/package.json'));
  packageDependencies(host,join(backend,'super-agent-host'));
  const exe=join(backend,'node/bin/node');
  copy(process.execPath,exe);
  copy(join(dirname(dirname(process.execPath)),'LICENSE'),join(backend,'node/LICENSE'));
  // Electron recognizes a distributable app by its executable name when launched from Finder.
  renameSync(join(contents,'MacOS','Electron'),join(contents,'MacOS',name));
  const plist=join(contents,'Info.plist');
  for(const [k,v] of Object.entries({CFBundleExecutable:name,CFBundleName:name, CFBundleDisplayName:name, CFBundleIdentifier:'dev.aotui.superagent',CFBundleShortVersionString:ui.version,CFBundleVersion:ui.version})) {
    run('/usr/libexec/PlistBuddy',['-c','Set :'+k+' '+v,plist]);
  }
  try { run('/usr/libexec/PlistBuddy',['-c','Delete :CFBundleLocalizations',plist],{stdio:'ignore'}); } catch {}
  run('/usr/libexec/PlistBuddy',['-c','Add :CFBundleLocalizations array',plist]);
  run('/usr/libexec/PlistBuddy',['-c','Add :CFBundleLocalizations:0 string zh_CN',plist]);
  run('/usr/libexec/PlistBuddy',['-c','Add :CFBundleLocalizations:1 string en',plist]);
  const verify=`import {createRequire} from 'node:module';
    import {AgentDriver} from '@aotui/agent-driver';
    import {SemanticAOTUIDrivenSource} from '@aotui/agent-driver-adapter';
    import {openOfficeService} from '@aotui/office-app/service';
    import {createRuntime} from '@aotui/runtime';
    const db=new (createRequire(import.meta.url)('better-sqlite3'))(':memory:');
    if(db.prepare('select 1 as value').get().value!==1 || typeof AgentDriver.prototype.closeAndDrain!=='function' ||
      typeof SemanticAOTUIDrivenSource.prototype.inspectContribution!=='function' || typeof openOfficeService!=='function' ||
      typeof createRuntime().retryExecutionFacts!=='function') throw Error('The installed platform is missing a required desktop contract.');
    db.close();`;
  run(exe,['--input-type=module','-e',verify],{cwd:join(backend,'super-agent-host'),env:{PATH:'/usr/bin:/bin'}});
  function verifyLinks(directory) {
    for (const entry of readdirSync(directory,{withFileTypes:true})) {
      const path=join(directory,entry.name);
      if (entry.isDirectory()) verifyLinks(path);
      if (entry.isSymbolicLink()) {
        const target=relative(realpathSync(app),realpathSync(path));
        if (target==='..' || target.startsWith('../') || isAbsolute(target)) throw new Error('Packaged dependency points outside the app: '+relative(app,path));
      }
    }
  }
  verifyLinks(app);
  run('/usr/bin/codesign',['--force','--deep','--sign','-',app]);
  run('/usr/bin/codesign',['--verify','--deep','--strict',app]);
  renameSync(app,target); process.stdout.write(target+'\n');
} finally { rmSync(build,{recursive:true,force:true}); }

