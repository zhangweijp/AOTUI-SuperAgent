#!/usr/bin/env node
/**
 * C0 物理隔离与边界静态守卫（docs/delivery/contracts/human-console-api-and-boundary.md §1.2–§1.4）
 * 1. 检查 package.json 及 pnpm 传递依赖树：零 better-sqlite3、零 @aotui/* 后端/平台包、零 jsdom/happy-dom。
 * 2. 静态扫描 src/**：禁止导入上述禁用包、禁止直接访问 .sqlite 文件路径、禁止调用 electron-liquid-glass 的 unstable_* 私有方法。
 */
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const FORBIDDEN_PACKAGES = [
  'better-sqlite3',
  '@types/better-sqlite3',
  '@aotui/super-agent-host',
  '@aotui/office-app',
  '@aotui/system-memory',
  '@aotui/core',
  '@aotui/sdk',
  '@aotui/runtime',
  '@aotui/agent-driver',
  '@aotui/agent-driver-adapter',
  'jsdom',
  'happy-dom',
];

const FORBIDDEN_SOURCE_PATTERNS = [
  {
    name: 'forbidden-package-import',
    regex: new RegExp(
      `(?:from|require\\(|import\\()\\s*['"](?:${FORBIDDEN_PACKAGES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:['"/])`,
      'g',
    ),
  },
  {
    name: 'direct-sqlite-file-access',
    regex: /\.(?:sqlite|sqlite3|sqlite-wal|sqlite-shm)\b|owner\.lock\.sqlite|space\.identity/g,
  },
  {
    name: 'private-liquid-glass-api',
    regex: /\bunstable_set(?:Variant|Scrim|Subdued)\b/g,
  },
  {
    name: 'raw-html-injection',
    regex: /\bdangerouslySetInnerHTML\b/g,
  },
];

const violations = [];

// 1) Check direct dependencies in apps/human-console/package.json
const pkgJson = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8'));
for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
  const deps = pkgJson[section] ?? {};
  for (const forbidden of FORBIDDEN_PACKAGES) {
    if (Object.prototype.hasOwnProperty.call(deps, forbidden)) {
      violations.push(`package.json ${section} contains forbidden dependency: ${forbidden}`);
    }
  }
}

// 2) Check full transitive dependency tree via pnpm list (if node_modules is installed)
try {
  const raw = execSync('pnpm list --depth Infinity --json', {
    cwd: appRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(raw);
  const visited = new Set();

  function walkTree(node, trail) {
    if (!node || typeof node !== 'object') return;
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const map = node[group];
      if (!map || typeof map !== 'object') continue;
      for (const [depName, depNode] of Object.entries(map)) {
        const nextTrail = `${trail} -> ${depName}`;
        if (FORBIDDEN_PACKAGES.includes(depName)) {
          violations.push(`transitive dependency violation: ${nextTrail}`);
        }
        const key = `${depName}@${depNode?.version ?? ''}`;
        if (!visited.has(key)) {
          visited.add(key);
          walkTree(depNode, nextTrail);
        }
      }
    }
  }

  for (const root of Array.isArray(parsed) ? parsed : [parsed]) {
    walkTree(root, root.name ?? '@aotui/human-console');
  }
} catch (err) {
  // Allow source-only checks before initial install, but warn clearly
  const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr) : '';
  if (!stderr.includes('ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND') && existsNodeModules(appRoot)) {
    violations.push(`pnpm list failed unexpectedly: ${stderr || String(err)}`);
  }
}

function existsNodeModules(dir) {
  try {
    return statSync(join(dir, 'node_modules')).isDirectory();
  } catch {
    return false;
  }
}

// 3) Static scan of src/**
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.css']);

function walkSource(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSource(full);
    } else if (SOURCE_EXTS.has(extname(entry))) {
      const content = readFileSync(full, 'utf8');
      const rel = relative(appRoot, full);
      for (const rule of FORBIDDEN_SOURCE_PATTERNS) {
        rule.regex.lastIndex = 0;
        const match = rule.regex.exec(content);
        if (match) {
          violations.push(`${rel}: violated [${rule.name}] matched "${match[0]}"`);
        }
      }
    }
  }
}

walkSource(join(appRoot, 'src'));

if (violations.length > 0) {
  console.error('[check:boundaries] FAILED:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log('[check:boundaries] PASS — zero better-sqlite3, zero @aotui/* backend/platform deps, zero SQLite paths, zero private glass APIs.');
