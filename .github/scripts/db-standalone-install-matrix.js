#!/usr/bin/env node
/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/*
 * ===========================================================================
 * WARNING: `run` installs firebase-admin and firebase from the public npm
 * registry (https://registry.npmjs.org/) on purpose, because it tests what
 * customers get. Run it locally only where installing from the public npm
 * registry is allowed (some organizations require a package proxy). Its normal
 * home is the GitHub-hosted runners in
 * .github/workflows/db-standalone-install-matrix.yml.
 * Outside GitHub Actions, `run` refuses to install unless you pass
 * --allow-local-installs.
 * ===========================================================================
 *
 * RTDB standalone install matrix. Temporary experiment, not meant to be merged.
 *
 * For one package manager setup and the running Node version, it installs real
 * firebase-admin (13.10.0, plus 14.6.0 on Node 22+) into fresh fixtures, once
 * per variant:
 *   - "published": exactly what customers get from npm today.
 *   - "pr10799": PR #10799's build, as the next release would ship it.
 *   - "f": option F, an unbundled admin entry that loads
 *     @firebase/database/standalone at runtime.
 *   - "c-ext": option C-ext, #10799's bundled admin entry with faye-websocket
 *     kept external and declared as a dependency.
 *   - "c-ext-fixes": C-ext plus the fixes every option needs: @firebase/app
 *     as an optional peer of @firebase/database (firebase-js-sdk#10797), and
 *     the type packages that @firebase/database-compat's .d.ts files import,
 *     declared as dependencies. Admin-only cases run it too, to show the new
 *     optional peer adds no install warnings for firebase-admin users.
 *   - "f-fixes": option F plus the same option-independent fixes, the
 *     combination the investigation report recommends.
 * The variant tarballs (from `pack`) are swapped in through
 * overrides/resolutions. Yarn 1 below Node 24.12 runs the candidate variants
 * with --ignore-engines, which shows whether they work there once the engines
 * floor comes down.
 *
 * On Node 24.12+ it also installs:
 *   - firebase and firebase-admin together: matching release trains
 *     (firebase@latest + firebase-admin 14.6.0), mismatched trains
 *     (firebase 12.19.0 + firebase-admin 14.6.0), and the parent-folder layout
 *     from firebase-admin-node#714 (firebase 12.19.0 in a folder,
 *     firebase-admin 14.6.0 alone in its functions/ subfolder)
 *   - firebase alone (firebase-js-sdk#10797)
 *
 * Package manager setups: npm, pnpm (default settings except
 * strictDepBuilds: false), pnpm with hoist=false, Yarn 1, Yarn 4 with
 * nodeLinker: node-modules, and Yarn 4 with Plug'n'Play (Yarn 4's default
 * linker). Both pnpm setups set strictDepBuilds: false, because with pnpm
 * 12's defaults the install fails until someone approves the build scripts of
 * @firebase/util and protobufjs. The default pnpm setup also records that
 * failure: it installs the published packages once more with pnpm's own
 * build-script defaults (admin-only and firebase-only cases) and reports the
 * result as data, which never fails the job.
 *
 * Every fixture pins the public registry in its own config files, then records
 * the effective registry, the install result, and the resolved versions. Then:
 *   - A connection check connects firebase-admin and/or a firebase client app
 *     to a local TLS server that records the RTDB WebSocket upgrade headers.
 *     No emulator and no real credentials. It lists which @firebase/* files
 *     each side loaded (from require.cache), and a separate admin-only process
 *     checks that no @firebase/app module gets loaded. Under Plug'n'Play the
 *     check runs with the fixture's .pnp.cjs preloaded.
 *   - A type check runs TypeScript on a small program that uses
 *     firebase-admin/database and/or firebase/database and
 *     firebase/compat/database, once with skipLibCheck: false and once with
 *     skipLibCheck: true, and attributes each error to the package whose file
 *     it's in.
 *
 * Results go to $GITHUB_STEP_SUMMARY (when set), plus summary.md and
 * results.json in the work directory.
 *
 * Commands:
 *   pack --variant <pr10799|f|f-fixes|c-ext|c-ext-fixes> --out <dir>
 *       [--repo <dir>]
 *       Pack the current build of @firebase/database and
 *       @firebase/database-compat as that variant, with a version suffix that
 *       can't collide with a published version. Build the matching variant
 *       first (see the workflow).
 *   run --pm <npm|pnpm|pnpm-strict|yarn1|yarn4|yarn4-pnp> --tarballs <dir>
 *       --work <dir> [--allow-local-installs] [--dry-run]
 *       Create the fixtures, install, check, and write the summary. The
 *       tarballs folder holds one folder per variant, as written by `pack`.
 *       --dry-run writes the fixtures and the summary without installing.
 *   check --dir <dir> --mode <admin|both|client> --cert-dir <dir> [--base <dir>]
 *       Run only the connection check against an existing install.
 *   sides --dir <dir> [--base <dir>]
 *       Print the versions each side resolves to (used under Plug'n'Play).
 *   summarize --results <results.json>
 *       Print the Markdown summary for an earlier run.
 *
 * `npm` and `pnpm` (12.23.0) come from PATH, Yarn 1 is the `yarn` on PATH
 * (1.22.22), and Yarn 4 runs as `corepack yarn@4.12.0`.
 */

'use strict';

const childProcess = require('child_process');
const fs = require('fs');
const https = require('https');
const Module = require('module');
const os = require('os');
const path = require('path');

const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
const ADMIN_13 = '13.10.0';
const ADMIN_14 = '14.6.0';
// "latest" keeps firebase on the same release train as the newest
// @firebase/database-compat that firebase-admin 14 resolves to, even after
// the next release.
const FIREBASE_MATCHING = 'latest';
// The last firebase 12.x. It pins @firebase/database-compat 2.1.7 and
// @firebase/app 0.16.2, older than what firebase-admin 14.6.0 resolves to.
const FIREBASE_OLDER = '12.19.0';
const PNPM_VERSION = '12.23.0';
const YARN1_VERSION = '1.22.22';
const YARN4_VERSION = '4.12.0';
const TYPESCRIPT_VERSION = '5.9.3';
const TYPES_NODE_RANGE = '^24.0.0';
const FAKE_ADMIN_TOKEN = 'install-matrix-fake-admin-token';
const ADMIN_NS = 'admin-ns';
const CLIENT_NS = 'client-ns';
const CHECK_DEADLINE_MS = 20000;
const CHECK_KILL_MS = 90000;
const PM_QUERY_KILL_MS = 5 * 60 * 1000;
const INSTALL_KILL_MS = 15 * 60 * 1000;
const TSC_KILL_MS = 5 * 60 * 1000;
const TRACKED_PACKAGES = [
  '@firebase/app',
  '@firebase/app-compat',
  '@firebase/component',
  '@firebase/util',
  '@firebase/logger',
  '@firebase/database',
  '@firebase/database-compat',
  'faye-websocket'
];
const BOOLEAN_FLAGS = new Set(['allow-local-installs', 'dry-run']);

/** The builds `pack` can produce and `run` swaps in. */
const CANDIDATES = {
  pr10799: {
    label: '#10799 as it will ship (bundled, faye-websocket inlined)',
    suffix: 'pr10799'
  },
  f: {
    label: 'option F (unbundled, loads @firebase/database/standalone)',
    suffix: 'unbundled'
  },
  'f-fixes': {
    label:
      'F + option-independent fixes (@firebase/app optional peer of @firebase/database; compat declares its type imports)',
    suffix: 'unbundledfixes'
  },
  'c-ext': {
    label: 'option C-ext (bundled, faye-websocket external and declared)',
    suffix: 'cext'
  },
  'c-ext-fixes': {
    label:
      'C-ext + option-independent fixes (@firebase/app optional peer of @firebase/database; compat declares its type imports)',
    suffix: 'cextfixes'
  }
};

const PACKAGE_MANAGERS = {
  npm: {
    label: 'npm',
    base: 'npm',
    command: ['npm'],
    registryArgs: ['config', 'get', 'registry'],
    installArgs: () => ['install', '--no-audit', '--no-fund'],
    // `--version` and `config get` never download anything.
    offlineSafe: true
  },
  pnpm: {
    label: 'pnpm',
    base: 'pnpm',
    command: ['pnpm'],
    registryArgs: ['config', 'get', 'registry'],
    // With CI=true pnpm defaults to --frozen-lockfile, which fails without a
    // lockfile.
    installArgs: () => ['install', '--no-frozen-lockfile'],
    expectedVersion: PNPM_VERSION,
    offlineSafe: false
  },
  'pnpm-strict': {
    label: 'pnpm (hoist=false)',
    base: 'pnpm',
    strict: true,
    command: ['pnpm'],
    registryArgs: ['config', 'get', 'registry'],
    installArgs: () => ['install', '--no-frozen-lockfile'],
    expectedVersion: PNPM_VERSION,
    offlineSafe: false
  },
  yarn1: {
    label: 'Yarn 1',
    base: 'yarn1',
    command: ['yarn'],
    registryArgs: ['config', 'get', 'registry'],
    installArgs: variant => [
      'install',
      '--non-interactive',
      '--no-progress',
      '--network-timeout',
      '600000',
      ...(variant.ignoreEngines ? ['--ignore-engines'] : [])
    ],
    expectedVersion: YARN1_VERSION,
    offlineSafe: true
  },
  yarn4: {
    label: 'Yarn 4 (node-modules)',
    base: 'yarn4',
    command: ['corepack', `yarn@${YARN4_VERSION}`],
    registryArgs: ['config', 'get', 'npmRegistryServer'],
    installArgs: () => ['install'],
    expectedVersion: YARN4_VERSION,
    offlineSafe: false
  },
  'yarn4-pnp': {
    label: "Yarn 4 (Plug'n'Play)",
    base: 'yarn4',
    pnp: true,
    command: ['corepack', `yarn@${YARN4_VERSION}`],
    registryArgs: ['config', 'get', 'npmRegistryServer'],
    installArgs: () => ['install'],
    expectedVersion: YARN4_VERSION,
    offlineSafe: false
  }
};

/** Small programs the type check compiles (see runTypecheck). */
const TYPECHECK_PROGRAMS = {
  admin: {
    file: 'install-matrix-admin.ts',
    text: [
      "import { initializeApp } from 'firebase-admin/app';",
      "import { enableLogging, getDatabase, ServerValue } from 'firebase-admin/database';",
      '',
      "const app = initializeApp({ projectId: 'demo-install-matrix', databaseURL: 'https://demo-install-matrix.firebaseio.com' }, 'typecheck-admin');",
      "export const write = getDatabase(app).ref('probe').set({ at: ServerValue.TIMESTAMP });",
      'enableLogging(false);',
      ''
    ].join('\n')
  },
  firebase: {
    file: 'install-matrix-firebase.ts',
    text: [
      "import { initializeApp } from 'firebase/app';",
      "import { getDatabase, onValue, ref } from 'firebase/database';",
      "import firebase from 'firebase/compat/app';",
      "import 'firebase/compat/database';",
      '',
      "const options = { projectId: 'demo-install-matrix', databaseURL: 'https://demo-install-matrix.firebaseio.com' };",
      "export const unsubscribe = onValue(ref(getDatabase(initializeApp(options, 'typecheck-modular')), 'probe'), () => {});",
      "export const compatRef = firebase.initializeApp(options, 'typecheck-compat').database().ref('probe');",
      ''
    ].join('\n')
  }
};
const TSCONFIGS = {
  types: 'tsconfig.install-matrix.json',
  typesSkipLib: 'tsconfig.install-matrix-skiplib.json'
};

// ---------------------------------------------------------------------------
// Small helpers

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      opts[key] = true;
    } else {
      const value = rest[++i];
      if (value === undefined) {
        throw new Error(`Missing value for --${key}`);
      }
      opts[key] = value;
    }
  }
  return { command, opts };
}

function requireOpt(opts, name) {
  if (!opts[name]) {
    throw new Error(`Missing --${name}`);
  }
  return opts[name];
}

function versionAtLeast(version, min) {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) {
      return (a[i] || 0) > (b[i] || 0);
    }
  }
  return true;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function lines(text) {
  return String(text || '')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '');
}

function lastLine(text) {
  const all = lines(text);
  return all.length ? all[all.length - 1].trim() : '';
}

function firstLine(err) {
  return String((err && (err.stack || err.message)) || err).split('\n')[0];
}

function sameRegistry(a, b) {
  return String(a).replace(/\/+$/, '') === String(b).replace(/\/+$/, '');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pass(detail) {
  return detail ? { status: 'pass', detail } : { status: 'pass' };
}

function fail(detail) {
  return { status: 'fail', detail };
}

function skip(detail) {
  return { status: 'skip', detail };
}

function notApplicable() {
  return { status: 'n/a' };
}

/**
 * Where Node would find `name` when it's required from `fromDir`. Under
 * Plug'n'Play (this process started with a .pnp.cjs preloaded), asks the PnP
 * API instead, which applies the same rules as the running resolver.
 */
function findPackageDir(name, fromDir) {
  if (process.versions.pnp && typeof Module.findPnpApi === 'function') {
    const issuer = fromDir.endsWith(path.sep) ? fromDir : fromDir + path.sep;
    const api = Module.findPnpApi(issuer);
    if (api) {
      try {
        const location = api.resolveToUnqualified(name, issuer);
        return location ? location.replace(/[\\/]+$/, '') : null;
      } catch (e) {
        return null;
      }
    }
  }
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(candidate)) {
      return fs.realpathSync(path.dirname(candidate));
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function packageVersion(dir) {
  return dir ? readJson(path.join(dir, 'package.json')).version : null;
}

const packageInfoCache = new Map();

/** The nearest package.json with a name, walking up from a loaded file. */
function packageOf(file) {
  const visited = [];
  let dir = path.dirname(file);
  let info = null;
  for (;;) {
    if (packageInfoCache.has(dir)) {
      info = packageInfoCache.get(dir);
      break;
    }
    visited.push(dir);
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) {
      try {
        const json = readJson(manifest);
        if (json.name) {
          info = { name: json.name, version: json.version };
          break;
        }
      } catch (e) {
        // Not a usable manifest (for example a nested {"type": "module"}).
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  for (const d of visited) {
    packageInfoCache.set(d, info);
  }
  return info;
}

/** The .pnp.cjs of the Plug'n'Play project that contains `dir`, if any. */
function findPnpFile(dir, root) {
  let current = dir;
  for (;;) {
    const candidate = path.join(current, '.pnp.cjs');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (current === root) {
      return null;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function requiresOf(source) {
  return new Set(
    [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
  );
}

function requiresDatabase(requires) {
  return [...requires].some(
    id => id === '@firebase/database' || id.startsWith('@firebase/database/')
  );
}

/** Describes the admin entry file that firebase-admin loads. */
function classifyAdminEntry(compatDir) {
  let source;
  try {
    source = fs.readFileSync(
      path.join(compatDir, 'dist', 'index.standalone.js'),
      'utf8'
    );
  } catch (e) {
    return `unreadable (${e.code})`;
  }
  const requires = requiresOf(source);
  let kind;
  if (requires.has('@firebase/database/standalone')) {
    kind = 'unbundled, loads @firebase/database/standalone';
  } else if (/^\s*setWebSocketImpl\(/m.test(source)) {
    kind = requires.has('faye-websocket')
      ? 'bundled, WebSocket wired, faye-websocket external'
      : 'bundled, WebSocket wired';
  } else {
    kind = 'bundled, no WebSocket wiring (#10796)';
  }
  if (requires.has('@firebase/app')) {
    kind += ', requires @firebase/app';
  }
  return `${kind} (${Math.round(source.length / 1024)} KB)`;
}

// ---------------------------------------------------------------------------
// pack: the variant tarballs

function cmdPack(opts) {
  const repo = path.resolve(opts.repo || path.join(__dirname, '..', '..'));
  const out = path.resolve(requireOpt(opts, 'out'));
  const variant = requireOpt(opts, 'variant');
  const candidate = CANDIDATES[variant];
  if (!candidate) {
    throw new Error(
      `--variant must be one of ${Object.keys(CANDIDATES).join(', ')}`
    );
  }
  const dbSrc = path.join(repo, 'packages', 'database');
  const compatSrc = path.join(repo, 'packages', 'database-compat');
  const compatEntry = fs.readFileSync(
    path.join(compatSrc, 'dist', 'index.standalone.js'),
    'utf8'
  );
  const dbEntry = fs.readFileSync(
    path.join(dbSrc, 'dist', 'index.standalone.js'),
    'utf8'
  );
  const dbPkg = readJson(path.join(dbSrc, 'package.json'));
  const compatPkg = readJson(path.join(compatSrc, 'package.json'));
  if (compatPkg.dependencies['@firebase/database'] !== dbPkg.version) {
    throw new Error(
      `@firebase/database-compat depends on @firebase/database ${compatPkg.dependencies['@firebase/database']}, but the build is ${dbPkg.version}.`
    );
  }

  // Refuse to pack a build that isn't the requested variant.
  const compatRequires = requiresOf(compatEntry);
  const wired = /^\s*setWebSocketImpl\(/m.test(compatEntry);
  const problems = [];
  const expect = (ok, text) => {
    if (!ok) {
      problems.push(text);
    }
  };
  if (variant === 'f' || variant === 'f-fixes') {
    expect(
      compatRequires.has('@firebase/database/standalone'),
      'the admin entry does not load @firebase/database/standalone'
    );
    expect(
      !requiresOf(dbEntry).has('@firebase/app'),
      "@firebase/database's standalone build still requires @firebase/app"
    );
    expect(
      dbPkg.exports && dbPkg.exports['./standalone'],
      '@firebase/database has no ./standalone export'
    );
    expect(
      fs.existsSync(path.join(dbSrc, 'standalone', 'package.json')),
      '@firebase/database has no standalone/package.json stub'
    );
  } else if (variant === 'pr10799') {
    expect(wired, 'the admin entry has no setWebSocketImpl call');
    expect(
      !compatRequires.has('faye-websocket') &&
        !requiresDatabase(compatRequires),
      'the admin entry requires faye-websocket or @firebase/database'
    );
  } else {
    expect(wired, 'the admin entry has no setWebSocketImpl call');
    expect(
      compatRequires.has('faye-websocket'),
      'the admin entry does not require faye-websocket'
    );
    expect(
      !requiresDatabase(compatRequires),
      'the admin entry requires @firebase/database instead of inlining it'
    );
    expect(
      !compatRequires.has('@firebase/app'),
      'the admin entry requires @firebase/app'
    );
  }
  if (problems.length) {
    throw new Error(
      `packages/database-compat/dist is not a ${variant} build: ${problems.join('; ')}. Build that variant first.`
    );
  }

  // A version suffix that can't collide with a published version or a
  // package manager's cache entry for one.
  const sha = process.env.GITHUB_SHA;
  const suffix = sha ? `g${sha.slice(0, 7)}` : `local.${Date.now()}`;
  const dbVersion = `${dbPkg.version}-${candidate.suffix}.${suffix}`;
  const compatVersion = `${compatPkg.version}-${candidate.suffix}.${suffix}`;
  const dbManifest = { ...dbPkg, version: dbVersion };
  const compatManifest = {
    ...compatPkg,
    version: compatVersion,
    dependencies: { ...compatPkg.dependencies, '@firebase/database': dbVersion }
  };
  const changes = [];
  if (variant === 'c-ext' || variant === 'c-ext-fixes') {
    if (dbManifest.exports && dbManifest.exports['./standalone']) {
      // C-ext doesn't use the subpath that option F adds.
      dbManifest.exports = { ...dbManifest.exports };
      delete dbManifest.exports['./standalone'];
    }
    if (Array.isArray(dbManifest.files)) {
      dbManifest.files = dbManifest.files.filter(
        f => f !== 'standalone/package.json'
      );
    }
    const faye = dbPkg.dependencies['faye-websocket'];
    compatManifest.dependencies['faye-websocket'] = faye;
    changes.push(
      `@firebase/database-compat declares faye-websocket ${faye}, which its admin entry now requires`
    );
  }
  if (variant === 'pr10799' && Array.isArray(dbManifest.files)) {
    dbManifest.files = dbManifest.files.filter(
      f => f !== 'standalone/package.json'
    );
  }
  if (variant === 'c-ext-fixes' || variant === 'f-fixes') {
    dbManifest.peerDependencies = {
      ...(dbPkg.peerDependencies || {}),
      '@firebase/app': '0.x'
    };
    dbManifest.peerDependenciesMeta = {
      ...(dbPkg.peerDependenciesMeta || {}),
      '@firebase/app': { optional: true }
    };
    changes.push(
      '@firebase/database declares @firebase/app as an optional peer'
    );
    for (const name of [
      'app-types',
      'auth-interop-types',
      'app-check-interop-types'
    ]) {
      const version = readJson(
        path.join(repo, 'packages', name, 'package.json')
      ).version;
      compatManifest.dependencies[`@firebase/${name}`] = version;
    }
    changes.push(
      '@firebase/database-compat declares @firebase/app-types, @firebase/auth-interop-types, and @firebase/app-check-interop-types'
    );
  }

  fs.mkdirSync(out, { recursive: true });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'rtdb-pack-'));
  const dbEntries =
    variant === 'f' || variant === 'f-fixes' ? ['dist', 'standalone'] : ['dist'];
  try {
    const dbFile = stageAndPack(
      dbSrc,
      dbManifest,
      dbEntries,
      path.join(staging, 'database'),
      out
    );
    const compatFile = stageAndPack(
      compatSrc,
      compatManifest,
      ['dist', 'standalone'],
      path.join(staging, 'database-compat'),
      out
    );
    const manifest = {
      variant,
      label: candidate.label,
      commit: sha || null,
      suffix,
      changes,
      packages: {
        '@firebase/database': { version: dbVersion, file: dbFile },
        '@firebase/database-compat': {
          version: compatVersion,
          file: compatFile
        }
      }
    };
    writeJson(path.join(out, 'manifest.json'), manifest);
    console.log(JSON.stringify(manifest, null, 2));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return 0;
}

function copyRecursive(from, to) {
  const stat = fs.statSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from)) {
      copyRecursive(path.join(from, entry), path.join(to, entry));
    }
  } else {
    fs.copyFileSync(from, to);
  }
}

function stageAndPack(srcDir, manifest, entries, stageDir, out) {
  fs.mkdirSync(stageDir, { recursive: true });
  for (const entry of entries) {
    copyRecursive(path.join(srcDir, entry), path.join(stageDir, entry));
  }
  writeJson(path.join(stageDir, 'package.json'), manifest);
  const result = childProcess.spawnSync(
    'npm',
    ['pack', '--ignore-scripts', '--json', '--pack-destination', out],
    {
      cwd: stageDir,
      // A throwaway npm cache keeps packing from touching the user's cache.
      env: {
        ...pmEnv(),
        npm_config_cache: path.join(path.dirname(stageDir), 'npm-cache')
      },
      encoding: 'utf8'
    }
  );
  if (result.status !== 0) {
    throw new Error(`npm pack failed in ${stageDir}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout)[0].filename;
}

// ---------------------------------------------------------------------------
// run: fixtures, installs, checks, summary

function adminVersionsFor(nodeVersion) {
  // firebase-admin 14 requires Node 22+.
  return versionAtLeast(nodeVersion, '22.0.0')
    ? [ADMIN_13, ADMIN_14]
    : [ADMIN_13];
}

function planCases(nodeVersion) {
  const cases = adminVersionsFor(nodeVersion).map(version => ({
    id: `admin-${version}`,
    label: `firebase-admin ${version} only`,
    installs: [
      {
        subdir: '.',
        deps: { 'firebase-admin': version },
        prototypeOverrides: 'global'
      }
    ],
    checkSubdir: '.',
    checkModes: ['admin'],
    hasAdmin: true,
    hasFirebase: false,
    typecheck: ['admin']
  }));
  if (versionAtLeast(nodeVersion, '24.12.0')) {
    cases.push(
      {
        id: 'same-project-matching',
        label: `firebase@${FIREBASE_MATCHING} + firebase-admin ${ADMIN_14} (matching release trains)`,
        installs: [
          {
            subdir: '.',
            deps: { firebase: FIREBASE_MATCHING, 'firebase-admin': ADMIN_14 },
            // The next release train would give both the new packages.
            prototypeOverrides: 'global'
          }
        ],
        checkSubdir: '.',
        checkModes: ['both', 'admin'],
        hasAdmin: true,
        hasFirebase: true,
        typecheck: ['admin', 'firebase']
      },
      {
        id: 'same-project-mismatched',
        label: `firebase ${FIREBASE_OLDER} + firebase-admin ${ADMIN_14} (mismatched trains)`,
        installs: [
          {
            subdir: '.',
            deps: { firebase: FIREBASE_OLDER, 'firebase-admin': ADMIN_14 },
            // Only firebase-admin would pick up a new release; firebase stays
            // on its own pinned versions.
            prototypeOverrides: 'admin-scoped'
          }
        ],
        checkSubdir: '.',
        checkModes: ['both', 'admin'],
        hasAdmin: true,
        hasFirebase: true,
        typecheck: ['admin', 'firebase']
      },
      {
        id: 'parent-folder',
        label: `firebase ${FIREBASE_OLDER} in the parent folder, firebase-admin ${ADMIN_14} alone in functions/ (firebase-admin-node#714 layout)`,
        installs: [
          {
            subdir: '.',
            deps: { firebase: FIREBASE_OLDER },
            prototypeOverrides: null
          },
          {
            subdir: 'functions',
            deps: { 'firebase-admin': ADMIN_14 },
            prototypeOverrides: 'global'
          }
        ],
        checkSubdir: 'functions',
        checkModes: ['both', 'admin'],
        hasAdmin: true,
        hasFirebase: true,
        typecheck: null
      },
      {
        id: 'firebase-only',
        label: `firebase@${FIREBASE_MATCHING} only, no firebase-admin (firebase-js-sdk#10797)`,
        installs: [
          {
            subdir: '.',
            deps: { firebase: FIREBASE_MATCHING },
            prototypeOverrides: 'global'
          }
        ],
        checkSubdir: '.',
        checkModes: ['client'],
        hasAdmin: false,
        hasFirebase: true,
        typecheck: ['firebase']
      }
    );
  }
  return cases;
}

function variantsFor(pm, nodeVersion, kase) {
  const variants = [{ id: 'published', candidate: null }];
  // Yarn 1 enforces engines, so below Node 24.12 it can't install today's
  // packages (the "published" row shows that). The candidates run with
  // --ignore-engines there, which shows whether they work once the floor
  // comes down.
  const yarn1BelowFloor =
    PACKAGE_MANAGERS[pm].base === 'yarn1' &&
    !versionAtLeast(nodeVersion, '24.12.0');
  for (const [id, candidate] of Object.entries(CANDIDATES)) {
    if (candidate.firebaseCasesOnly && !(kase && kase.hasFirebase)) {
      continue;
    }
    variants.push(
      yarn1BelowFloor
        ? { id: `${id}-ignore-engines`, candidate: id, ignoreEngines: true }
        : { id, candidate: id }
    );
  }
  return variants;
}

/**
 * Overrides (npm, pnpm) or resolutions (Yarn) that swap in a variant.
 * 'global' replaces every copy in the tree. 'admin-scoped' replaces only
 * firebase-admin's copy, so firebase keeps its own pinned versions.
 */
function overrideEntries(pm, mode, proto) {
  const compat = `file:${proto.compat.file}`;
  const db = `file:${proto.db.file}`;
  if (mode === 'global') {
    return { '@firebase/database-compat': compat, '@firebase/database': db };
  }
  // The variant's compat depends on exactly proto.db.version, which exists
  // only as the tarball, so a version-keyed entry matches nothing else.
  const dbKey = `@firebase/database@${proto.db.version}`;
  switch (PACKAGE_MANAGERS[pm].base) {
    case 'npm':
      return {
        'firebase-admin': { '@firebase/database-compat': compat },
        [dbKey]: db
      };
    case 'pnpm':
      return {
        'firebase-admin>@firebase/database-compat': compat,
        [dbKey]: db
      };
    case 'yarn1':
      // Yarn 1 resolutions can't select by version, only by path.
      return {
        'firebase-admin/@firebase/database-compat': compat,
        'firebase-admin/**/@firebase/database': db
      };
    case 'yarn4':
      return {
        'firebase-admin/@firebase/database-compat': compat,
        [dbKey]: db
      };
    default:
      throw new Error(`Unknown package manager ${pm}`);
  }
}

function writeFixture(
  dir,
  { pm, deps, devDeps, overrides, proto, pnpmBuildDefaults }
) {
  fs.mkdirSync(dir, { recursive: true });
  const manager = PACKAGE_MANAGERS[pm];
  const pkg = {
    name: 'rtdb-install-matrix-fixture',
    version: '1.0.0',
    private: true,
    dependencies: deps
  };
  if (devDeps) {
    pkg.devDependencies = devDeps;
  }
  const entries = overrides ? overrideEntries(pm, overrides, proto) : null;
  if (entries && manager.base === 'npm') {
    pkg.overrides = entries;
  }
  if (entries && (manager.base === 'yarn1' || manager.base === 'yarn4')) {
    pkg.resolutions = entries;
  }
  if (manager.base === 'yarn4') {
    pkg.packageManager = `yarn@${YARN4_VERSION}`;
  }
  writeJson(path.join(dir, 'package.json'), pkg);

  // Pin the public registry in the fixture itself, so neither a machine-wide
  // config (such as a corporate registry proxy) nor the user's own config
  // decides where packages come from.
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  switch (manager.base) {
    case 'npm':
      write(
        '.npmrc',
        `registry=${PUBLIC_REGISTRY}\naudit=false\nfund=false\nupdate-notifier=false\n`
      );
      break;
    case 'pnpm': {
      write('.npmrc', `registry=${PUBLIC_REGISTRY}\n`);
      // pnpm 11+ reads install settings from pnpm-workspace.yaml. Without
      // strictDepBuilds: false, pnpm 12 fails the install until someone
      // approves the build scripts of @firebase/util and protobufjs. The
      // pnpmBuildDefaults probe (runPnpmDefaultsProbes) leaves it out on
      // purpose, to record that failure.
      const yaml = pnpmBuildDefaults ? [] : ['strictDepBuilds: false'];
      if (manager.strict) {
        // No hidden node_modules/.pnpm/node_modules folder, so each package
        // can load only what it declares (plus the project's own direct
        // dependencies).
        yaml.push('hoist: false');
      }
      if (entries) {
        yaml.push('overrides:');
        for (const [key, value] of Object.entries(entries)) {
          yaml.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
        }
      }
      if (yaml.length) {
        write('pnpm-workspace.yaml', yaml.join('\n') + '\n');
      }
      break;
    }
    case 'yarn1':
      write('.yarnrc', `registry "${PUBLIC_REGISTRY}"\n`);
      write('.npmrc', `registry=${PUBLIC_REGISTRY}\n`);
      break;
    case 'yarn4':
      write(
        '.yarnrc.yml',
        [
          `npmRegistryServer: ${JSON.stringify(PUBLIC_REGISTRY.replace(/\/$/, ''))}`,
          // pnp is Yarn 4's default; written out so the fixture says it.
          `nodeLinker: ${manager.pnp ? 'pnp' : 'node-modules'}`,
          'enableTelemetry: false',
          'enableImmutableInstalls: false',
          ''
        ].join('\n')
      );
      // An empty yarn.lock makes this folder its own project, which the
      // functions/ folder in the parent-folder case needs.
      write('yarn.lock', '');
      break;
    default:
      throw new Error(`Unknown package manager ${pm}`);
  }
}

/** tsconfig files and source files for the type check. */
function writeTypecheck(dir, kinds) {
  const files = kinds.map(kind => {
    const program = TYPECHECK_PROGRAMS[kind];
    fs.writeFileSync(path.join(dir, program.file), program.text);
    return program.file;
  });
  for (const [key, file] of Object.entries(TSCONFIGS)) {
    writeJson(path.join(dir, file), {
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: key === 'typesSkipLib',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        types: ['node']
      },
      files
    });
  }
}

function pmEnv() {
  const env = { ...process.env };
  // Let the fixture's own config decide the registry: drop registry settings
  // from the environment (npm_config_registry, YARN_NPM_REGISTRY_SERVER, ...).
  for (const key of Object.keys(env)) {
    if (
      /^(npm_config_|yarn_|pnpm_config_)/i.test(key) &&
      /registry/i.test(key)
    ) {
      delete env[key];
    }
  }
  return {
    ...env,
    npm_config_update_notifier: 'false',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    COREPACK_ENABLE_STRICT: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
    // With CI=true, Yarn 4 refuses to create a lockfile unless this is off.
    YARN_ENABLE_IMMUTABLE_INSTALLS: 'false',
    YARN_ENABLE_TELEMETRY: '0'
  };
}

function spawnPm(pm, args, cwd, options) {
  const [command, ...prefix] = PACKAGE_MANAGERS[pm].command;
  return childProcess.spawnSync(command, [...prefix, ...args], {
    cwd,
    env: pmEnv(),
    ...options
  });
}

function capturePm(pm, args, cwd) {
  // The kill switch keeps one stuck package manager from costing the rest of
  // the job's results.
  const result = spawnPm(pm, args, cwd, {
    encoding: 'utf8',
    timeout: PM_QUERY_KILL_MS,
    maxBuffer: 16 * 1024 * 1024
  });
  if (result.status === 0) {
    return { ok: true, value: lastLine(result.stdout) };
  }
  const output = lines(`${result.stderr || ''}\n${result.stdout || ''}`);
  return {
    ok: false,
    value: null,
    error: result.error
      ? result.error.message
      : (output.find(line => /error/i.test(line)) || output[0] || '').trim() ||
        `exit ${result.status}`
  };
}

function commandLine(pm, variant) {
  return [
    ...PACKAGE_MANAGERS[pm].command,
    ...PACKAGE_MANAGERS[pm].installArgs(variant)
  ].join(' ');
}

function installFixture(pm, dir, variant) {
  const logFile = path.join(dir, 'install.log');
  const fd = fs.openSync(logFile, 'w');
  const started = Date.now();
  let result;
  try {
    // Same kill switch as capturePm, sized for a slow install.
    result = spawnPm(pm, PACKAGE_MANAGERS[pm].installArgs(variant), dir, {
      stdio: ['ignore', fd, fd],
      timeout: INSTALL_KILL_MS
    });
  } finally {
    fs.closeSync(fd);
  }
  const log = fs.readFileSync(logFile, 'utf8');
  return {
    ok: result.status === 0,
    exitCode: result.status,
    signal: result.signal || null,
    spawnError: result.error ? result.error.message : null,
    seconds: Math.round((Date.now() - started) / 1000),
    enginesBlocked: /The engine "node" is incompatible with this module/.test(
      log
    ),
    engineWarnings: lines(log)
      .filter(line =>
        /EBADENGINE|Unsupported engine|engine "node" is incompatible|current: \{/i.test(
          line
        )
      )
      .slice(0, 12),
    // Peer dependency messages (the firebase-admin-node#614, #973, #1327,
    // and #1656 class): npm ERESOLVE, pnpm "missing/unmet peer", Yarn 1
    // "unmet peer dependency", Yarn 4 YN0002/YN0060/YN0086.
    peerWarnings: lines(log)
      .filter(line =>
        /unmet peer|missing peer|incorrect peer|peer dep|issues with peer|YN0002|YN0060|YN0086|ERESOLVE/i.test(
          line
        )
      )
      .slice(0, 12),
    // Build-script messages: pnpm 10+ doesn't run dependency install scripts
    // unless they're approved (see runPnpmDefaultsProbes).
    buildScriptMessages: lines(log)
      .filter(line =>
        /build script|approve-builds|IGNORED_BUILDS|allowBuilds|onlyBuiltDependencies|strictDepBuilds/i.test(
          line
        )
      )
      .slice(0, 12),
    tail: lines(log).slice(-8)
  };
}

/**
 * pnpm's own build-script defaults, as a pnpm user with no settings gets
 * them: installs the published packages for the admin-only and firebase-only
 * cases without strictDepBuilds: false, and records whether the install
 * stops and which build scripts pnpm names. Data only; it never fails the
 * job.
 */
function runPnpmDefaultsProbes(ctx, nodeVersion) {
  const probes = [];
  const cases = planCases(nodeVersion).filter(
    kase => kase.id.startsWith('admin-') || kase.id === 'firebase-only'
  );
  for (const kase of cases) {
    const id = `${kase.id}--pnpm-defaults`;
    const dir = path.join(ctx.work, 'pnpm-defaults', id);
    const probe = {
      id,
      case: kase.id,
      label: kase.label,
      fixture: path.relative(ctx.work, dir),
      registry: null,
      registryOk: null,
      result: null,
      harnessError: null
    };
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      writeFixture(dir, {
        pm: ctx.pm,
        deps: kase.installs[0].deps,
        pnpmBuildDefaults: true
      });
      if (ctx.queryPm) {
        probe.registry = capturePm(
          ctx.pm,
          PACKAGE_MANAGERS[ctx.pm].registryArgs,
          dir
        );
        probe.registryOk =
          probe.registry.ok &&
          sameRegistry(probe.registry.value, PUBLIC_REGISTRY);
      }
      if (!ctx.dryRun && probe.registryOk) {
        probe.result = installFixture(ctx.pm, dir, { id: 'published' });
      }
    } catch (err) {
      probe.harnessError = err.stack || String(err);
    }
    probes.push(probe);
  }
  return probes;
}

function makeCert(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  const result = childProcess.spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyFile,
      '-out',
      certFile,
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1'
    ],
    { encoding: 'utf8' }
  );
  if (result.status !== 0) {
    throw new Error(`openssl failed: ${result.stderr || result.error}`);
  }
  return { dir, certFile };
}

function guardInstalls(opts) {
  if (process.env.GITHUB_ACTIONS === 'true') {
    return;
  }
  if (!opts['allow-local-installs']) {
    throw new Error(
      'Refusing to install outside GitHub Actions. This script installs from the public npm registry on purpose. ' +
        'Run it locally only where installing from the public npm registry is allowed (some organizations require a package proxy), ' +
        'and pass --allow-local-installs to confirm. --dry-run writes the fixtures without installing.'
    );
  }
  console.warn(
    'WARNING: installing from the public npm registry. Only do this where that is allowed.'
  );
}

function readCandidates(tarballsDir) {
  const protos = {};
  for (const [id, candidate] of Object.entries(CANDIDATES)) {
    const dir = path.join(tarballsDir, id);
    const manifest = readJson(path.join(dir, 'manifest.json'));
    if (manifest.variant !== id) {
      throw new Error(`${dir}/manifest.json is for ${manifest.variant}`);
    }
    const entry = name => {
      const pkg = manifest.packages[name];
      const file = path.join(dir, pkg.file);
      if (!fs.existsSync(file)) {
        throw new Error(`Missing tarball ${file}`);
      }
      return { version: pkg.version, file };
    };
    protos[id] = {
      id,
      label: candidate.label,
      commit: manifest.commit,
      changes: manifest.changes || [],
      compat: entry('@firebase/database-compat'),
      db: entry('@firebase/database')
    };
  }
  return protos;
}

function cmdRun(opts) {
  const pm = requireOpt(opts, 'pm');
  if (!PACKAGE_MANAGERS[pm]) {
    throw new Error(
      `--pm must be one of ${Object.keys(PACKAGE_MANAGERS).join(', ')}`
    );
  }
  const dryRun = Boolean(opts['dry-run']);
  if (!dryRun) {
    guardInstalls(opts);
  }
  const work = path.resolve(requireOpt(opts, 'work'));
  const protos = readCandidates(path.resolve(requireOpt(opts, 'tarballs')));
  fs.mkdirSync(work, { recursive: true });

  const nodeVersion = process.versions.node;
  const manager = PACKAGE_MANAGERS[pm];
  // A dry run must not download anything, and pnpm (a native binary fetched
  // on first use) or Corepack's Yarn 4 might.
  const queryPm = !dryRun || manager.offlineSafe;
  const meta = {
    node: nodeVersion,
    pm,
    pmLabel: manager.label,
    pmVersion: queryPm ? capturePm(pm, ['--version'], work) : null,
    expectedPmVersion: manager.expectedVersion || null,
    registry: PUBLIC_REGISTRY,
    typescript: TYPESCRIPT_VERSION,
    protos,
    dryRun,
    startedAt: new Date().toISOString()
  };
  const ctx = {
    pm,
    work,
    protos,
    dryRun,
    queryPm,
    cert: dryRun ? null : makeCert(path.join(work, 'tls'))
  };

  const records = [];
  const resultsFile = path.join(work, 'results.json');
  for (const kase of planCases(nodeVersion)) {
    for (const variant of variantsFor(pm, nodeVersion, kase)) {
      console.log(`== ${kase.label} · ${variant.id}`);
      const record = runCase(kase, variant, ctx);
      records.push(record);
      console.log(`   ${summarizeRecordForLog(record)}`);
      // Keep what's done so far even if the job dies later.
      writeJson(resultsFile, { meta, records });
    }
  }
  if (manager.base === 'pnpm' && !manager.strict) {
    console.log("== pnpm's own build-script defaults (data only)");
    meta.pnpmDefaults = runPnpmDefaultsProbes(ctx, nodeVersion);
    writeJson(resultsFile, { meta, records });
  }

  const markdown = renderSummary(meta, records);
  fs.writeFileSync(path.join(work, 'summary.md'), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n');
  }
  console.log(markdown);
  const unexpected = records.filter(isUnexpectedFailure);
  if (unexpected.length) {
    console.error(
      `Unexpected failures (candidate build or harness): ${unexpected.map(r => r.id).join(', ')}`
    );
    return 1;
  }
  return 0;
}

function runCase(kase, variant, ctx) {
  const id = `${kase.id}--${variant.id}`;
  const root = path.join(ctx.work, 'fixtures', id);
  const proto = variant.candidate ? ctx.protos[variant.candidate] : null;
  const record = {
    id,
    case: kase.id,
    label: kase.label,
    variant: variant.id,
    candidate: variant.candidate || null,
    ignoreEngines: Boolean(variant.ignoreEngines),
    pm: ctx.pm,
    node: process.versions.node,
    fixture: path.relative(ctx.work, root),
    hasAdmin: kase.hasAdmin,
    hasClient: kase.checkModes.some(
      mode => mode === 'both' || mode === 'client'
    ),
    overrideMode: null,
    dryRun: ctx.dryRun,
    installs: [],
    resolved: null,
    checkRuns: [],
    typechecks: {},
    checks: {},
    harnessError: null
  };
  try {
    fs.rmSync(root, { recursive: true, force: true });
    for (const install of kase.installs) {
      const dir = path.join(root, install.subdir);
      const overrides =
        proto && install.prototypeOverrides ? install.prototypeOverrides : null;
      if (overrides) {
        record.overrideMode = overrides;
      }
      const typecheckHere =
        kase.typecheck && install.subdir === kase.checkSubdir;
      writeFixture(dir, {
        pm: ctx.pm,
        deps: install.deps,
        devDeps: typecheckHere
          ? { typescript: TYPESCRIPT_VERSION, '@types/node': TYPES_NODE_RANGE }
          : null,
        overrides,
        proto
      });
      if (typecheckHere) {
        writeTypecheck(dir, kase.typecheck);
      }
      const entry = {
        subdir: install.subdir,
        deps: install.deps,
        overrides,
        command: commandLine(ctx.pm, variant),
        registry: ctx.queryPm
          ? capturePm(ctx.pm, PACKAGE_MANAGERS[ctx.pm].registryArgs, dir)
          : null,
        result: null
      };
      entry.registryOk = entry.registry
        ? entry.registry.ok &&
          sameRegistry(entry.registry.value, PUBLIC_REGISTRY)
        : null;
      record.installs.push(entry);
      if (ctx.dryRun) {
        continue;
      }
      if (!entry.registryOk) {
        // Results from any other registry wouldn't show what customers get.
        break;
      }
      entry.result = installFixture(ctx.pm, dir, variant);
      if (!entry.result.ok) {
        break;
      }
    }
    const installed =
      !ctx.dryRun &&
      record.installs.length === kase.installs.length &&
      record.installs.every(entry => entry.result && entry.result.ok);
    if (installed) {
      const checkDir = path.join(root, kase.checkSubdir);
      const pnpFile = PACKAGE_MANAGERS[ctx.pm].pnp
        ? findPnpFile(checkDir, root)
        : null;
      record.resolved = PACKAGE_MANAGERS[ctx.pm].pnp
        ? runSidesChild(checkDir, root, pnpFile)
        : resolveSides(checkDir, root);
      for (const mode of kase.checkModes) {
        record.checkRuns.push(
          runCheckChild(checkDir, mode, ctx.cert, root, pnpFile)
        );
      }
      if (kase.typecheck) {
        for (const key of Object.keys(TSCONFIGS)) {
          record.typechecks[key] = runTypecheck(ctx.pm, checkDir, key);
        }
      }
    }
  } catch (err) {
    record.harnessError = err.stack || String(err);
  }
  record.checks = evaluateCase(record, proto, kase);
  return record;
}

/** Versions each side resolves to on disk (the check shows what loads). */
function resolveSides(checkDir, root) {
  const rel = dir => (dir ? path.relative(root, dir) : null);
  const sides = {};
  const adminDir = findPackageDir('firebase-admin', checkDir);
  if (adminDir) {
    const compatDir = findPackageDir('@firebase/database-compat', adminDir);
    const dbDir = compatDir && findPackageDir('@firebase/database', compatDir);
    const fromCompat = name =>
      packageVersion(compatDir && findPackageDir(name, compatDir));
    sides.admin = {
      'firebase-admin': packageVersion(adminDir),
      '@firebase/database-compat': packageVersion(compatDir),
      '@firebase/database': packageVersion(dbDir),
      '@firebase/util': fromCompat('@firebase/util'),
      '@firebase/component': fromCompat('@firebase/component'),
      '@firebase/logger': fromCompat('@firebase/logger'),
      'faye-websocket': packageVersion(
        (dbDir && findPackageDir('faye-websocket', dbDir)) ||
          (compatDir && findPackageDir('faye-websocket', compatDir))
      ),
      adminEntry: compatDir ? classifyAdminEntry(compatDir) : null,
      paths: { compat: rel(compatDir), database: rel(dbDir) }
    };
  }
  const firebaseDir = findPackageDir('firebase', checkDir);
  if (firebaseDir) {
    const appDir = findPackageDir('@firebase/app', firebaseDir);
    const dbDir = findPackageDir('@firebase/database', firebaseDir);
    const compatDir = findPackageDir('@firebase/database-compat', firebaseDir);
    sides.client = {
      firebase: packageVersion(firebaseDir),
      '@firebase/app': packageVersion(appDir),
      '@firebase/database': packageVersion(dbDir),
      '@firebase/database-compat': packageVersion(compatDir),
      '@firebase/util': packageVersion(
        dbDir && findPackageDir('@firebase/util', dbDir)
      ),
      '@firebase/component': packageVersion(
        appDir && findPackageDir('@firebase/component', appDir)
      ),
      '@firebase/logger': packageVersion(
        appDir && findPackageDir('@firebase/logger', appDir)
      ),
      // What @firebase/database itself can reach (firebase-js-sdk#10797).
      'app reachable from @firebase/database': dbDir
        ? packageVersion(findPackageDir('@firebase/app', dbDir)) || 'no'
        : null,
      paths: { app: rel(appDir), database: rel(dbDir) }
    };
  }
  return sides;
}

/** resolveSides in a child process with the fixture's .pnp.cjs preloaded. */
function runSidesChild(checkDir, root, pnpFile) {
  const result = childProcess.spawnSync(
    process.execPath,
    [
      ...(pnpFile ? ['-r', pnpFile] : []),
      __filename,
      'sides',
      '--dir',
      checkDir,
      '--base',
      root
    ],
    { encoding: 'utf8', timeout: CHECK_KILL_MS, maxBuffer: 16 * 1024 * 1024 }
  );
  const line = lines(result.stdout).find(l => l.startsWith('SIDES '));
  if (!line) {
    return {
      error: `sides check failed (${result.status}): ${lines(result.stderr).slice(-2).join(' / ')}`
    };
  }
  return JSON.parse(line.slice('SIDES '.length));
}

function cmdSides(opts) {
  const dir = path.resolve(requireOpt(opts, 'dir'));
  const base = path.resolve(opts.base || dir);
  console.log(`SIDES ${JSON.stringify(resolveSides(dir, base))}`);
  return 0;
}

function runCheckChild(checkDir, mode, cert, root, pnpFile) {
  // The check process ends itself after CHECK_DEADLINE_MS. The kill switch is
  // for a check process that hangs anyway, so later cases still run.
  const result = childProcess.spawnSync(
    process.execPath,
    [
      ...(pnpFile ? ['-r', pnpFile] : []),
      __filename,
      'check',
      '--dir',
      checkDir,
      '--mode',
      mode,
      '--cert-dir',
      cert.dir,
      '--base',
      root
    ],
    {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: cert.certFile },
      encoding: 'utf8',
      timeout: CHECK_KILL_MS,
      maxBuffer: 32 * 1024 * 1024
    }
  );
  fs.writeFileSync(
    path.join(root, `check-${mode}.log`),
    `${result.stdout || ''}\n--- stderr ---\n${result.stderr || ''}`
  );
  const line = lines(result.stdout).find(l => l.startsWith('RESULT '));
  const crashed = {
    mode,
    crashed: true,
    exit: result.status === null ? result.signal : result.status,
    stderrTail: lines(result.stderr).slice(-4).join(' / ')
  };
  if (!line) {
    return crashed;
  }
  try {
    return JSON.parse(line.slice('RESULT '.length));
  } catch (e) {
    return { ...crashed, stderrTail: `unparseable RESULT line: ${e.message}` };
  }
}

/**
 * Runs TypeScript on the fixture's type-check program. Under Plug'n'Play it
 * runs through Yarn, which applies its Plug'n'Play patch to TypeScript.
 */
function runTypecheck(pm, dir, key) {
  const tsconfig = TSCONFIGS[key];
  const args = ['-p', tsconfig, '--pretty', 'false'];
  const options = {
    cwd: dir,
    encoding: 'utf8',
    timeout: TSC_KILL_MS,
    maxBuffer: 32 * 1024 * 1024
  };
  const result = PACKAGE_MANAGERS[pm].pnp
    ? spawnPm(pm, ['tsc', ...args], dir, options)
    : childProcess.spawnSync(
        process.execPath,
        [path.join(dir, 'node_modules', 'typescript', 'bin', 'tsc'), ...args],
        options
      );
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  fs.writeFileSync(path.join(dir, `${key}.log`), output);
  const errors = [];
  for (const line of lines(output)) {
    const m = line.match(/^(.*?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
    if (m) {
      errors.push({
        package: tsErrorPackage(m[1]),
        code: m[4],
        file: shortTsPath(m[1]),
        line: Number(m[2]),
        message: m[5].slice(0, 300)
      });
    }
  }
  return {
    exit: result.status === null ? result.signal : result.status,
    spawnError: result.error ? result.error.message : null,
    errors,
    tail: lines(output).slice(-4)
  };
}

/** The package whose file a TypeScript error is in (last node_modules/<pkg>). */
function tsErrorPackage(file) {
  const norm = file.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('node_modules/');
  if (idx === -1) {
    return '(project)';
  }
  const parts = norm.slice(idx + 'node_modules/'.length).split('/');
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

function shortTsPath(file) {
  const norm = file.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('node_modules/');
  return idx === -1 ? path.basename(norm) : norm.slice(idx);
}

const FIREBASE_TS_PACKAGE =
  /^(@firebase\/.+|firebase|firebase-admin|\(project\))$/;

function typecheckCheck(run) {
  if (!run) {
    return skip('did not run');
  }
  if (run.spawnError) {
    return fail(`tsc did not run: ${run.spawnError}`);
  }
  if (!run.errors.length && run.exit !== 0) {
    return fail(
      `tsc exited ${run.exit} with no diagnostics: ${run.tail.join(' / ')}`
    );
  }
  const ours = run.errors.filter(e => FIREBASE_TS_PACKAGE.test(e.package));
  const others = run.errors.length - ours.length;
  if (!ours.length) {
    return pass(
      others ? `0 in Firebase packages, ${others} elsewhere` : '0 errors'
    );
  }
  const sample = ours
    .slice(0, 3)
    .map(e => `${e.package} ${e.code} ${e.message}`)
    .join('; ');
  return fail(
    `${ours.length} in Firebase packages${others ? ` (+${others} elsewhere)` : ''}: ${sample}`
  );
}

function childCheck(run, key) {
  if (!run) {
    return skip('check did not run');
  }
  if (run.crashed) {
    return fail(
      `check process ended without a result (${run.exit}): ${run.stderrTail}`
    );
  }
  return (run.checks && run.checks[key]) || fail(`no ${key} result`);
}

function evaluateCase(record, proto, kase) {
  const checks = {};
  if (record.harnessError) {
    checks.harness = fail(firstLine(record.harnessError));
  }

  const queried = record.installs.filter(entry => entry.registry);
  if (!queried.length) {
    checks.registry = record.dryRun
      ? skip('not queried in a dry run')
      : fail('no registry check ran');
  } else {
    const bad = queried.filter(entry => !entry.registryOk);
    checks.registry = bad.length
      ? fail(bad.map(e => e.registry.value || e.registry.error).join('; '))
      : pass();
  }

  let installed = false;
  if (record.dryRun) {
    checks.install = skip('dry run');
  } else {
    const failed = record.installs.find(
      entry => !entry.result || !entry.result.ok
    );
    if (failed || record.installs.length === 0) {
      checks.install = fail(describeInstallFailure(failed));
    } else {
      installed = true;
      const seconds = record.installs.reduce(
        (sum, e) => sum + e.result.seconds,
        0
      );
      const peerWarnings = record.installs.reduce(
        (sum, e) => sum + (e.result.peerWarnings || []).length,
        0
      );
      checks.install = pass(
        `${seconds} s${peerWarnings ? `, ${peerWarnings} peer dependency messages` : ''}`
      );
    }
  }
  const notInstalled = skip(record.dryRun ? 'dry run' : 'not installed');

  if (!record.candidate) {
    checks.override = notApplicable();
  } else if (!installed) {
    checks.override = notInstalled;
  } else if (record.resolved && record.resolved.error) {
    checks.override = fail(record.resolved.error);
  } else {
    const admin = (record.resolved && record.resolved.admin) || {};
    const client = (record.resolved && record.resolved.client) || {};
    const problems = [];
    if (record.hasAdmin) {
      if (admin['@firebase/database-compat'] !== proto.compat.version) {
        problems.push(
          `admin got @firebase/database-compat ${admin['@firebase/database-compat']}`
        );
      }
      if (admin['@firebase/database'] !== proto.db.version) {
        problems.push(
          `admin got @firebase/database ${admin['@firebase/database']}`
        );
      }
    } else if (client['@firebase/database'] !== proto.db.version) {
      problems.push(
        `firebase got @firebase/database ${client['@firebase/database']}`
      );
    }
    if (
      record.overrideMode === 'admin-scoped' &&
      client['@firebase/database'] === proto.db.version
    ) {
      problems.push('firebase got the variant @firebase/database too');
    }
    checks.override = problems.length ? fail(problems.join('; ')) : pass();
  }

  const both = record.checkRuns.find(run => run.mode === 'both');
  const adminOnly = record.checkRuns.find(run => run.mode === 'admin');
  const clientOnly = record.checkRuns.find(run => run.mode === 'client');
  if (record.hasAdmin) {
    const primary = both || adminOnly;
    checks.adminConnects = installed
      ? childCheck(primary, 'adminConnects')
      : notInstalled;
    checks.adminHeaders = installed
      ? childCheck(primary, 'adminHeaders')
      : notInstalled;
  }
  if (record.hasClient) {
    const clientRun = both || clientOnly;
    checks.clientConnects = installed
      ? childCheck(clientRun, 'clientConnects')
      : notInstalled;
    checks.clientNotAdmin = installed
      ? childCheck(clientRun, 'clientNotAdmin')
      : notInstalled;
  }
  if (record.hasAdmin && both) {
    checks.adminSideNoApp = installed
      ? childCheck(both, 'adminSideNoApp')
      : notInstalled;
    checks.adminOnlyHeaders = installed
      ? childCheck(adminOnly, 'adminHeaders')
      : notInstalled;
  } else if (record.hasAdmin && record.hasClient) {
    checks.adminSideNoApp = notInstalled;
    checks.adminOnlyHeaders = notInstalled;
  }
  if (record.hasAdmin) {
    checks.noFirebaseApp = installed
      ? childCheck(adminOnly, 'noFirebaseApp')
      : notInstalled;
  }
  if (kase && kase.typecheck) {
    for (const key of Object.keys(TSCONFIGS)) {
      checks[key] = installed
        ? typecheckCheck(record.typechecks[key])
        : notInstalled;
    }
  }
  return checks;
}

function describeInstallFailure(entry) {
  if (!entry) {
    return 'no install ran';
  }
  if (!entry.result) {
    if (entry.registryOk === false) {
      return `skipped: effective registry is ${entry.registry.value || entry.registry.error}`;
    }
    return 'skipped';
  }
  const r = entry.result;
  if (r.enginesBlocked) {
    return `engines: ${(r.tail.find(l => /engine "node" is incompatible/.test(l)) || '').trim()}`;
  }
  if (r.spawnError) {
    return `could not run: ${r.spawnError}`;
  }
  return `exit ${r.exitCode === null ? r.signal : r.exitCode}: ${r.tail.slice(-2).join(' / ')}`;
}

/**
 * Checks that fail the job when a candidate variant fails them: the harness,
 * the registry, the install, the override, and firebase-admin's runtime
 * behavior. Client-side and type-check results are data about each option
 * (several are expected to fail until the option-independent fixes land), so
 * they never fail the job.
 */
const JOB_FAILING_CHECKS = [
  'harness',
  'registry',
  'install',
  'override',
  'adminConnects',
  'adminHeaders',
  'adminSideNoApp',
  'adminOnlyHeaders',
  'noFirebaseApp'
];

/**
 * The job fails only if a candidate build failed one of the checks above
 * where it could be tested, or if the harness itself broke. Failures in
 * "published" rows are data about today's packages.
 */
function isUnexpectedFailure(record) {
  if (record.harnessError) {
    return true;
  }
  if (record.dryRun) {
    return false;
  }
  if (record.checks.registry.status === 'fail') {
    return true;
  }
  if (!record.candidate) {
    return false;
  }
  if (record.checks.install.status !== 'pass') {
    const enginesBlocked = record.installs.some(
      e => e.result && e.result.enginesBlocked
    );
    return !(record.pm === 'yarn1' && enginesBlocked && !record.ignoreEngines);
  }
  return JOB_FAILING_CHECKS.some(
    key => record.checks[key] && record.checks[key].status === 'fail'
  );
}

function summarizeRecordForLog(record) {
  return Object.entries(record.checks)
    .map(([key, check]) => `${key}=${check.status}`)
    .join(' ');
}

// ---------------------------------------------------------------------------
// check: the connection check (runs in its own process)

function cmdCheck(opts) {
  const dir = path.resolve(requireOpt(opts, 'dir'));
  const mode = requireOpt(opts, 'mode');
  if (!['admin', 'both', 'client'].includes(mode)) {
    throw new Error('--mode must be admin, both, or client');
  }
  const certDir = path.resolve(requireOpt(opts, 'cert-dir'));
  const certFile = path.join(certDir, 'cert.pem');
  if (process.env.NODE_EXTRA_CA_CERTS !== certFile) {
    // Node reads NODE_EXTRA_CA_CERTS only at startup, so run again with it
    // (keeping node options such as a preloaded .pnp.cjs).
    const again = childProcess.spawnSync(
      process.execPath,
      [...process.execArgv, ...process.argv.slice(1)],
      {
        stdio: 'inherit',
        env: { ...process.env, NODE_EXTRA_CA_CERTS: certFile }
      }
    );
    return again.status === null ? 1 : again.status;
  }
  connectionCheck({ dir, mode, certDir, base: path.resolve(opts.base || dir) });
  // connectionCheck exits the process itself once it has a result.
  return new Promise(() => {});
}

function connectionCheck({ dir, mode, certDir, base }) {
  // RTDB sends even localhost connections through an environment proxy.
  for (const name of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'http_proxy',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy'
  ]) {
    delete process.env[name];
  }
  delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;

  const rel = file => path.relative(base, file) || '.';
  const result = {
    mode,
    node: process.version,
    pnp: Boolean(process.versions.pnp),
    dir: rel(dir),
    adminVersion: null,
    firebaseVersion: null,
    connections: {},
    errors: [],
    warnings: [],
    appRequests: []
  };
  const note = (list, text) => {
    if (list.length < 30) {
      list.push(String(text).slice(0, 400));
    }
  };

  // Record every request for @firebase/app, including ones that fail.
  const originalLoad = Module._load;
  Module._load = function (request, parent) {
    if (/^@firebase\/app(-compat)?(\/|$)/.test(request)) {
      const from = parent && parent.filename ? rel(parent.filename) : '?';
      note(result.appRequests, `${request} (from ${from})`);
    }
    return originalLoad.apply(this, arguments);
  };
  process.on('uncaughtException', err =>
    note(result.errors, `uncaught: ${firstLine(err)}`)
  );
  process.on('unhandledRejection', err =>
    note(result.errors, `unhandled rejection: ${firstLine(err)}`)
  );
  for (const level of ['warn', 'error']) {
    const original = console[level];
    console[level] = (...args) => {
      note(result.warnings, args.map(String).join(' '));
      original.apply(console, args);
    };
  }

  const requireFromFixture = Module.createRequire(
    path.join(dir, 'install-matrix-entry.js')
  );
  const roots = { admin: [], client: [] };
  const expected = {
    both: [ADMIN_NS, CLIENT_NS],
    admin: [ADMIN_NS],
    client: [CLIENT_NS]
  }[mode];
  const server = https.createServer({
    key: fs.readFileSync(path.join(certDir, 'key.pem')),
    cert: fs.readFileSync(path.join(certDir, 'cert.pem'))
  });

  let deadline = null;
  let finished = false;
  const finish = reason => {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(deadline);
    result.finishedBecause = reason;
    try {
      describeLoadedModules(result, roots, mode, rel);
      result.checks = evaluateConnections(result, mode);
    } catch (err) {
      note(result.errors, `harness: ${firstLine(err)}`);
      result.checks = result.checks || {};
    }
    server.close();
    process.stdout.write(`RESULT ${JSON.stringify(result)}\n`, () =>
      process.exit(0)
    );
  };

  server.on('upgrade', (req, socket) => {
    const ns =
      new URL(req.url, 'https://localhost').searchParams.get('ns') || '(none)';
    if (!result.connections[ns]) {
      result.connections[ns] = {
        authorization: req.headers['authorization'] || null,
        userAgent: req.headers['user-agent'] || null,
        gmpid:
          req.headers['x-firebase-gmpid'] === undefined
            ? null
            : req.headers['x-firebase-gmpid'],
        appCheck: req.headers['x-firebase-appcheck'] ? '(present)' : null
      };
    }
    socket.destroy();
    if (expected.every(name => result.connections[name])) {
      finish('all expected connections arrived');
    }
  });
  server.on('request', (req, res) => {
    note(
      result.errors,
      `unexpected plain HTTPS request ${req.method} ${req.url}`
    );
    res.destroy();
  });
  server.on('tlsClientError', err =>
    note(result.errors, `TLS handshake failed: ${err.message}`)
  );

  // No host: listen on both IPv4 and IPv6, since "localhost" may resolve to
  // either one.
  server.listen(0, () => {
    const port = server.address().port;
    // One deadline for connections that may never come (for example "No
    // transports available" on Node < 22 with a bundle that lost its
    // WebSocket setup, or a client that can't load @firebase/app).
    // finish() clears it.
    deadline = setTimeout(() => finish('deadline'), CHECK_DEADLINE_MS);
    if (mode !== 'admin') {
      startClient(requireFromFixture, port, result, roots, note);
    }
    if (mode !== 'client') {
      startAdmin(requireFromFixture, dir, port, result, roots, note);
    }
  });
}

function startClient(requireFromFixture, port, result, roots, note) {
  try {
    roots.client = ['firebase/app', 'firebase/database'].map(id =>
      requireFromFixture.resolve(id)
    );
    const { initializeApp, SDK_VERSION } = requireFromFixture('firebase/app');
    const { getDatabase, ref, onValue } =
      requireFromFixture('firebase/database');
    result.firebaseVersion = SDK_VERSION || null;
    const app = initializeApp(
      {
        apiKey: 'fake-api-key',
        projectId: 'demo-install-matrix',
        appId: '1:000000000000:web:0000000000000000',
        databaseURL: `https://localhost:${port}?ns=${CLIENT_NS}`
      },
      'install-matrix-client'
    );
    onValue(
      ref(getDatabase(app), 'probe'),
      () => {},
      err => note(result.errors, `client listener: ${err.message}`)
    );
  } catch (err) {
    note(result.errors, `client setup: ${firstLine(err)}`);
  }
}

function startAdmin(requireFromFixture, dir, port, result, roots, note) {
  try {
    result.adminVersion = packageVersion(findPackageDir('firebase-admin', dir));
    roots.admin = ['firebase-admin/app', 'firebase-admin/database'].map(id =>
      requireFromFixture.resolve(id)
    );
    const { initializeApp } = requireFromFixture('firebase-admin/app');
    const { getDatabase } = requireFromFixture('firebase-admin/database');
    const app = initializeApp(
      {
        credential: {
          getAccessToken: async () => ({
            access_token: FAKE_ADMIN_TOKEN,
            expires_in: 3600
          })
        },
        databaseURL: `https://localhost:${port}?ns=${ADMIN_NS}`
      },
      'install-matrix-admin'
    );
    getDatabase(app)
      .ref('probe')
      .on(
        'value',
        () => {},
        err => note(result.errors, `admin listener: ${err.message}`)
      );
  } catch (err) {
    note(result.errors, `admin setup: ${firstLine(err)}`);
  }
}

/** Every module reachable from the roots through module.children. */
function moduleClosure(rootFiles) {
  const seen = new Set();
  const stack = rootFiles.map(file => require.cache[file]).filter(Boolean);
  while (stack.length) {
    const mod = stack.pop();
    if (seen.has(mod)) {
      continue;
    }
    seen.add(mod);
    for (const child of mod.children || []) {
      stack.push(child);
    }
  }
  return [...seen].map(mod => mod.filename).filter(Boolean);
}

function trackedFiles(files, rel) {
  const out = [];
  for (const file of files) {
    const info = packageOf(file);
    if (info && TRACKED_PACKAGES.includes(info.name)) {
      out.push({ package: info.name, version: info.version, file: rel(file) });
    }
  }
  return out.sort((a, b) =>
    (a.package + a.file).localeCompare(b.package + b.file)
  );
}

function describeLoadedModules(result, roots, mode, rel) {
  result.sides = {};
  if (mode !== 'client') {
    result.sides.admin = trackedFiles(moduleClosure(roots.admin), rel);
  }
  if (mode !== 'admin') {
    result.sides.client = trackedFiles(moduleClosure(roots.client), rel);
  }
  if (mode === 'both') {
    const clientFiles = new Set(result.sides.client.map(entry => entry.file));
    result.shared = result.sides.admin.filter(entry =>
      clientFiles.has(entry.file)
    );
  }
  result.appFiles = Object.keys(require.cache)
    .filter(file => {
      const info = packageOf(file);
      return info && /^@firebase\/app(-compat)?$/.test(info.name);
    })
    .map(rel);
}

function evaluateConnections(result, mode) {
  const checks = {};
  if (mode !== 'client') {
    const admin = result.connections[ADMIN_NS];
    checks.adminConnects = admin
      ? pass()
      : fail('no WebSocket upgrade from firebase-admin');
    if (!admin) {
      checks.adminHeaders = fail('no connection');
    } else {
      const version = result.adminVersion
        ? escapeRegExp(result.adminVersion)
        : '[^/]+';
      const userAgent = new RegExp(`^Firebase/5/${version}/[^/]+/AdminNode$`);
      const problems = [];
      if (admin.authorization !== `Bearer ${FAKE_ADMIN_TOKEN}`) {
        problems.push(
          `Authorization ${admin.authorization ? JSON.stringify(admin.authorization) : 'missing'}`
        );
      }
      if (!userAgent.test(admin.userAgent || '')) {
        problems.push(`User-Agent ${JSON.stringify(admin.userAgent)}`);
      }
      checks.adminHeaders = problems.length
        ? fail(problems.join('; '))
        : pass();
    }
  }
  if (mode !== 'admin') {
    const client = result.connections[CLIENT_NS];
    const clientError = result.errors.find(e => /^client /.test(e));
    checks.clientConnects = client
      ? pass()
      : fail(clientError || 'no WebSocket upgrade from the firebase client');
    if (!client) {
      checks.clientNotAdmin = fail('no connection');
    } else {
      const problems = [];
      if (client.authorization) {
        problems.push(
          `sent Authorization ${JSON.stringify(client.authorization)}`
        );
      }
      if (
        /AdminNode/.test(client.userAgent || '') ||
        !/\/Node$/.test(client.userAgent || '')
      ) {
        problems.push(`User-Agent ${JSON.stringify(client.userAgent)}`);
      }
      checks.clientNotAdmin = problems.length
        ? fail(problems.join('; '))
        : pass();
    }
  }
  if (mode === 'both') {
    const appOnAdminSide = result.sides.admin.filter(entry =>
      /^@firebase\/app(-compat)?$/.test(entry.package)
    );
    checks.adminSideNoApp = appOnAdminSide.length
      ? fail(
          `admin side loaded ${appOnAdminSide.map(entry => entry.file).join(', ')}`
        )
      : pass();
  } else if (mode === 'admin') {
    const problems = [
      ...result.appFiles.map(file => `loaded ${file}`),
      ...result.appRequests.map(r => `required ${r}`)
    ];
    checks.noFirebaseApp = problems.length ? fail(problems.join('; ')) : pass();
  }
  return checks;
}

// ---------------------------------------------------------------------------
// Markdown summary

const ICONS = { pass: '✅', fail: '❌', skip: '⏭️', 'n/a': 'n/a' };

function escapeCell(text) {
  return String(text)
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');
}

function cell(check, label) {
  if (!check) {
    return 'n/a';
  }
  const icon = ICONS[check.status] || check.status;
  const text = [label, check.detail].filter(Boolean).join(': ');
  return text ? `${icon} ${escapeCell(text)}` : icon;
}

function joinCells(...parts) {
  return parts.filter(Boolean).join('<br>');
}

function resolvedCell(record) {
  const resolved = record.resolved || {};
  if (resolved.error) {
    return escapeCell(resolved.error);
  }
  const parts = [];
  if (resolved.admin) {
    const admin = resolved.admin;
    parts.push(
      escapeCell(
        `admin: compat ${admin['@firebase/database-compat']} · database ${admin['@firebase/database']} · ${admin.adminEntry}`
      )
    );
  }
  if (resolved.client && !record.hasAdmin) {
    const client = resolved.client;
    parts.push(
      escapeCell(
        `firebase ${client.firebase}: database ${client['@firebase/database']} · @firebase/app reachable from it: ${client['app reachable from @firebase/database']}`
      )
    );
  }
  if (!parts.length) {
    return 'n/a';
  }
  return record.candidate
    ? joinCells(...parts, cell(record.checks.override, 'override'))
    : joinCells(...parts);
}

function renderSummary(meta, records) {
  const out = [];
  const pmVersion = meta.pmVersion
    ? meta.pmVersion.ok
      ? meta.pmVersion.value
      : `version check failed: ${meta.pmVersion.error}`
    : 'version not queried in a dry run';
  out.push(
    `## RTDB standalone install matrix: Node ${meta.node} · ${meta.pmLabel} ${pmVersion}`
  );
  out.push('');
  if (meta.dryRun) {
    out.push('**Dry run:** fixtures written, nothing installed or checked.');
    out.push('');
  }
  if (
    meta.pmVersion &&
    meta.pmVersion.ok &&
    meta.expectedPmVersion &&
    meta.pmVersion.value !== meta.expectedPmVersion
  ) {
    out.push(`**Note:** expected ${meta.pmLabel} ${meta.expectedPmVersion}.`);
    out.push('');
  }
  out.push('Variants (tarballs swapped in through overrides or resolutions):');
  out.push('');
  out.push('- `published`: what customers get from npm today');
  for (const proto of Object.values(meta.protos)) {
    out.push(
      `- \`${proto.id}\`: ${proto.label}. \`@firebase/database-compat@${proto.compat.version}\`, \`@firebase/database@${proto.db.version}\`` +
        (proto.changes.length
          ? `. Package changes: ${proto.changes.join('; ')}`
          : '')
    );
  }
  out.push('');
  out.push(
    `Every fixture pins \`${meta.registry}\` in its own config files. Type checks use TypeScript ${meta.typescript}.`
  );
  out.push('');
  out.push(
    '**How to read this:** "published" rows show what customers get today, so their failures are data and never fail the job. ' +
      'The job fails only if a candidate variant failed an install, override, or firebase-admin runtime check where it could be tested, ' +
      'or if the harness broke. Firebase client and type-check results are data for every variant. Yarn 1 below Node 24.12 is expected ' +
      'to fail on engines in the "published" row; the candidates run there with --ignore-engines.'
  );
  out.push('');
  out.push(
    '| Case | Variant | Registry | Install | Resolved | Admin connection | Firebase client connection | Admin-only process: no `@firebase/app` | Types (skipLibCheck false / true) |'
  );
  out.push('|---|---|---|---|---|---|---|---|---|');
  for (const record of records) {
    const c = record.checks;
    out.push(
      [
        '',
        escapeCell(record.label),
        record.variant,
        cell(c.registry),
        cell(c.install),
        resolvedCell(record),
        record.hasAdmin
          ? joinCells(
              cell(c.adminConnects, 'connects'),
              cell(c.adminHeaders, 'headers'),
              c.harness && cell(c.harness, 'harness')
            )
          : joinCells('n/a', c.harness && cell(c.harness, 'harness')),
        record.hasClient
          ? joinCells(
              cell(c.clientConnects, 'connects'),
              cell(c.clientNotAdmin, 'not admin'),
              c.adminSideNoApp &&
                cell(c.adminSideNoApp, 'admin side has no @firebase/app')
            )
          : 'n/a',
        record.hasAdmin
          ? joinCells(
              cell(c.noFirebaseApp),
              c.adminOnlyHeaders && cell(c.adminOnlyHeaders, 'headers')
            )
          : 'n/a',
        c.types || c.typesSkipLib
          ? joinCells(
              cell(c.types, 'skipLibCheck false'),
              cell(c.typesSkipLib, 'skipLibCheck true')
            )
          : 'n/a',
        ''
      ]
        .join(' | ')
        .trim()
    );
  }
  out.push('');
  if (meta.pnpmDefaults) {
    out.push(...renderPnpmDefaults(meta.pnpmDefaults));
  }
  for (const record of records) {
    out.push(...renderDetails(record));
  }
  return out.join('\n');
}

function renderPnpmDefaults(probes) {
  const out = [];
  out.push("### pnpm's own build-script defaults (data only)");
  out.push('');
  out.push(
    'The rows above set `strictDepBuilds: false`. These installs of the published packages leave it out, as a pnpm user with no settings would, ' +
      'to show whether the install stops until build scripts are approved. They never fail the job.'
  );
  out.push('');
  out.push('| Case | Registry | Install | Build-script messages |');
  out.push('|---|---|---|---|');
  for (const probe of probes) {
    let registry = 'not queried in a dry run';
    if (probe.registry) {
      registry = probe.registryOk
        ? ICONS.pass
        : `${ICONS.fail} ${escapeCell(probe.registry.value || probe.registry.error)}`;
    }
    let install = probe.registry ? 'not run' : 'not run (dry run)';
    if (probe.harnessError) {
      install = `${ICONS.fail} harness error: ${escapeCell(firstLine(probe.harnessError))}`;
    } else if (probe.result) {
      install = probe.result.ok
        ? `exit 0 in ${probe.result.seconds} s`
        : `failed (${escapeCell(describeInstallFailure(probe))})`;
    }
    const messages =
      probe.result && probe.result.buildScriptMessages.length
        ? probe.result.buildScriptMessages
            .slice(0, 4)
            .map(line => escapeCell(code(line.trim())))
            .join('<br>')
        : probe.result
          ? 'none'
          : 'n/a';
    out.push(
      ['', escapeCell(probe.label), registry, install, messages, '']
        .join(' | ')
        .trim()
    );
  }
  out.push('');
  return out;
}

function code(text) {
  return '`' + String(text).replace(/`/g, "'") + '`';
}

function renderDetails(record) {
  const out = [];
  out.push(
    `<details><summary>${escapeHtml(record.label)} · ${record.variant}</summary>`
  );
  out.push('');
  out.push(
    `- Fixture: ${code(record.fixture)}${record.overrideMode ? `, overrides: ${record.overrideMode}` : ''}`
  );
  for (const entry of record.installs) {
    const registry = entry.registry
      ? entry.registry.ok
        ? entry.registry.value
        : `error: ${entry.registry.error}`
      : 'not queried';
    const deps = Object.entries(entry.deps)
      .map(([name, version]) => `${name}@${version}`)
      .join(', ');
    let result = 'not run';
    if (entry.result) {
      result = entry.result.ok
        ? `exit 0 in ${entry.result.seconds} s`
        : `failed (${describeInstallFailure(entry)})`;
    }
    out.push(
      `- Install in ${code(entry.subdir)} (${deps}): ${code(entry.command)}, effective registry ${code(registry)}, ${result}`
    );
    if (entry.result && entry.result.engineWarnings.length) {
      out.push(
        `  - Engine messages: ${entry.result.engineWarnings.slice(0, 6).map(code).join(' ')}`
      );
    }
    if (entry.result && (entry.result.peerWarnings || []).length) {
      out.push(
        `  - Peer dependency messages: ${entry.result.peerWarnings.slice(0, 6).map(code).join(' ')}`
      );
    }
  }
  if (record.resolved) {
    if (record.resolved.error) {
      out.push(`- Resolved on disk: ${code(record.resolved.error)}`);
    }
    for (const side of ['admin', 'client']) {
      const resolved = record.resolved[side];
      if (resolved) {
        const versions = Object.entries(resolved)
          .filter(([key]) => key !== 'paths')
          .map(([key, value]) => `${key} ${value}`)
          .join(', ');
        out.push(`- Resolved on disk (${side} side): ${escapeHtml(versions)}`);
      }
    }
  }
  for (const run of record.checkRuns) {
    if (run.crashed) {
      out.push(
        `- Check (${run.mode}): no result (${run.exit}): ${code(run.stderrTail)}`
      );
      continue;
    }
    const label = {
      both: 'client + admin in one process',
      admin: 'admin-only process',
      client: 'firebase client only'
    }[run.mode];
    out.push(
      `- Check (${label}), ${run.node}${run.pnp ? ", Plug'n'Play" : ''}, ended because ${run.finishedBecause}:`
    );
    for (const [ns, conn] of Object.entries(run.connections)) {
      out.push(
        `  - ${ns} upgrade: Authorization ${code(conn.authorization)}, User-Agent ${code(conn.userAgent)}, X-Firebase-GMPID ${code(conn.gmpid)}`
      );
    }
    for (const side of Object.keys(run.sides || {})) {
      out.push(`  - ${side} side loaded: ${formatFiles(run.sides[side])}`);
    }
    if (run.shared) {
      out.push(`  - Loaded by both sides: ${formatFiles(run.shared)}`);
    }
    out.push(
      `  - @firebase/app files in require.cache: ${run.appFiles && run.appFiles.length ? run.appFiles.map(code).join(' ') : 'none'}; requests for @firebase/app: ${run.appRequests.length ? run.appRequests.map(code).join(' ') : 'none'}`
    );
    if (run.errors.length) {
      out.push(`  - Errors: ${run.errors.slice(0, 6).map(code).join(' ')}`);
    }
    if (run.warnings.length) {
      out.push(`  - Warnings: ${run.warnings.slice(0, 4).map(code).join(' ')}`);
    }
  }
  for (const [key, run] of Object.entries(record.typechecks || {})) {
    const counts = {};
    for (const e of run.errors) {
      counts[e.package] = (counts[e.package] || 0) + 1;
    }
    out.push(
      `- Type check (${key === 'types' ? 'skipLibCheck false' : 'skipLibCheck true'}): exit ${run.exit}, ${run.errors.length} errors${
        run.errors.length
          ? ` (${Object.entries(counts)
              .map(([p, n]) => `${p}: ${n}`)
              .join(', ')})`
          : ''
      }`
    );
    for (const e of run.errors.slice(0, 8)) {
      out.push(`  - ${code(`${e.file}:${e.line} ${e.code} ${e.message}`)}`);
    }
  }
  if (record.harnessError) {
    out.push(`- Harness error: ${code(firstLine(record.harnessError))}`);
  }
  out.push('');
  out.push('</details>');
  out.push('');
  return out;
}

function formatFiles(files) {
  if (!files || !files.length) {
    return 'none';
  }
  return files
    .map(entry => `${entry.package}@${entry.version} ${code(entry.file)}`)
    .join(', ');
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function cmdSummarize(opts) {
  const { meta, records } = readJson(path.resolve(requireOpt(opts, 'results')));
  console.log(renderSummary(meta, records));
  return 0;
}

// ---------------------------------------------------------------------------

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const commands = {
    pack: cmdPack,
    run: cmdRun,
    check: cmdCheck,
    sides: cmdSides,
    summarize: cmdSummarize
  };
  if (!commands[command]) {
    console.error(
      'Usage: db-standalone-install-matrix.js <pack|run|check|sides|summarize> [options] (see the comment at the top)'
    );
    return 2;
  }
  return commands[command](opts);
}

if (require.main === module) {
  main().then(
    code => {
      process.exitCode = code;
    },
    err => {
      console.error(err.stack || String(err));
      process.exitCode = 1;
    }
  );
} else {
  module.exports = {
    CANDIDATES,
    JOB_FAILING_CHECKS,
    PACKAGE_MANAGERS,
    PUBLIC_REGISTRY,
    TSCONFIGS,
    adminVersionsFor,
    classifyAdminEntry,
    evaluateCase,
    findPackageDir,
    findPnpFile,
    isUnexpectedFailure,
    makeCert,
    overrideEntries,
    planCases,
    renderSummary,
    resolveSides,
    runCheckChild,
    runPnpmDefaultsProbes,
    runTypecheck,
    tsErrorPackage,
    typecheckCheck,
    variantsFor,
    writeFixture,
    writeTypecheck
  };
}
