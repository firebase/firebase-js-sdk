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
 * For one package manager and the running Node version, it installs real
 * firebase-admin (13.10.0, plus 14.6.0 on Node 22+) into fresh fixtures, two
 * ways:
 *   - "published": exactly what customers get from npm today.
 *   - "prototype": this branch's unbundled @firebase/database-compat and
 *     @firebase/database tarballs (from `pack`) swapped in through
 *     overrides/resolutions.
 * Yarn 1 below Node 24.12 also gets "prototype-ignore-engines", which shows
 * whether the prototype itself works there once the engines floor comes down.
 *
 * On Node 24.12+ it also installs firebase and firebase-admin together:
 *   - matching release trains: firebase@latest + firebase-admin 14.6.0
 *   - mismatched trains: firebase 12.19.0 + firebase-admin 14.6.0
 *   - the parent-folder layout from firebase-admin-node#714: firebase 12.19.0
 *     in a folder, firebase-admin 14.6.0 alone in its functions/ subfolder
 *
 * Every fixture pins the public registry in its own config files, then records
 * the effective registry, the install result, and the resolved versions. Then
 * a connection check connects firebase-admin (and, in the firebase +
 * firebase-admin cases, a firebase client app in the same process) to a local
 * TLS server that records the RTDB WebSocket upgrade headers. No emulator and
 * no real credentials. It lists which @firebase/* files each side loaded (from
 * require.cache), and a separate admin-only process checks that no
 * @firebase/app module gets loaded.
 *
 * Results go to $GITHUB_STEP_SUMMARY (when set), plus summary.md and
 * results.json in the work directory.
 *
 * Commands:
 *   pack --out <dir> [--repo <dir>]
 *       Pack this branch's built @firebase/database and @firebase/database-compat
 *       (build them first) with a "-unbundled.<id>" version suffix.
 *   run --pm <npm|pnpm|yarn1|yarn4> --tarballs <dir> --work <dir>
 *       [--allow-local-installs] [--dry-run]
 *       Create the fixtures, install, check, and write the summary. --dry-run
 *       writes the fixtures and the summary without installing anything.
 *   check --dir <dir> --mode <admin|both> --cert-dir <dir> [--base <dir>]
 *       Run only the connection check against an existing install.
 *   summarize --results <results.json>
 *       Print the Markdown summary for an earlier run.
 *
 * Package managers: `npm` and `pnpm` (12.23.0) come from PATH, Yarn 1 is the
 * `yarn` on PATH (1.22.22), and Yarn 4 runs as `corepack yarn@4.12.0`.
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
const FAKE_ADMIN_TOKEN = 'install-matrix-fake-admin-token';
const ADMIN_NS = 'admin-ns';
const CLIENT_NS = 'client-ns';
const CHECK_DEADLINE_MS = 20000;
const CHECK_KILL_MS = 90000;
const PM_QUERY_KILL_MS = 5 * 60 * 1000;
const INSTALL_KILL_MS = 15 * 60 * 1000;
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

const PACKAGE_MANAGERS = {
  npm: {
    label: 'npm',
    command: ['npm'],
    registryArgs: ['config', 'get', 'registry'],
    installArgs: () => ['install', '--no-audit', '--no-fund'],
    // `--version` and `config get` never download anything.
    offlineSafe: true
  },
  pnpm: {
    label: 'pnpm',
    command: ['pnpm'],
    registryArgs: ['config', 'get', 'registry'],
    // With CI=true pnpm defaults to --frozen-lockfile, which fails without a
    // lockfile.
    installArgs: () => ['install', '--no-frozen-lockfile'],
    expectedVersion: PNPM_VERSION,
    offlineSafe: false
  },
  yarn1: {
    label: 'Yarn 1',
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
    label: 'Yarn 4',
    command: ['corepack', `yarn@${YARN4_VERSION}`],
    registryArgs: ['config', 'get', 'npmRegistryServer'],
    installArgs: () => ['install'],
    expectedVersion: YARN4_VERSION,
    offlineSafe: false
  }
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

/** Where Node would find `name` when it's required from `fromDir`. */
function findPackageDir(name, fromDir) {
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
  let kind;
  if (/require\(['"]@firebase\/database\/standalone['"]\)/.test(source)) {
    kind = 'unbundled, loads @firebase/database/standalone';
  } else if (/^\s*setWebSocketImpl\(/m.test(source)) {
    kind = 'bundled, WebSocket wired';
  } else {
    kind = 'bundled, no WebSocket wiring (#10796)';
  }
  if (/require\(['"]@firebase\/app['"]\)/.test(source)) {
    kind += ', requires @firebase/app';
  }
  return `${kind} (${Math.round(source.length / 1024)} KB)`;
}

// ---------------------------------------------------------------------------
// pack: this branch's prototype tarballs

function cmdPack(opts) {
  const repo = path.resolve(opts.repo || path.join(__dirname, '..', '..'));
  const out = path.resolve(requireOpt(opts, 'out'));
  const dbSrc = path.join(repo, 'packages', 'database');
  const compatSrc = path.join(repo, 'packages', 'database-compat');

  // Refuse to pack a build that isn't the unbundled prototype.
  const compatEntry = fs.readFileSync(
    path.join(compatSrc, 'dist', 'index.standalone.js'),
    'utf8'
  );
  if (!/require\(['"]@firebase\/database\/standalone['"]\)/.test(compatEntry)) {
    throw new Error(
      'packages/database-compat/dist/index.standalone.js does not load @firebase/database/standalone. Build this branch first.'
    );
  }
  const dbEntry = fs.readFileSync(
    path.join(dbSrc, 'dist', 'index.standalone.js'),
    'utf8'
  );
  if (/require\(['"]@firebase\/app['"]\)/.test(dbEntry)) {
    throw new Error(
      'packages/database/dist/index.standalone.js still requires @firebase/app.'
    );
  }
  const dbPkg = readJson(path.join(dbSrc, 'package.json'));
  const compatPkg = readJson(path.join(compatSrc, 'package.json'));
  if (!dbPkg.exports || !dbPkg.exports['./standalone']) {
    throw new Error('@firebase/database has no ./standalone export.');
  }
  if (compatPkg.dependencies['@firebase/database'] !== dbPkg.version) {
    throw new Error(
      `@firebase/database-compat depends on @firebase/database ${compatPkg.dependencies['@firebase/database']}, but the build is ${dbPkg.version}.`
    );
  }

  // A version suffix that can't collide with a published version or a
  // package manager's cache entry for one.
  const sha = process.env.GITHUB_SHA;
  const suffix = sha ? `g${sha.slice(0, 7)}` : `local.${Date.now()}`;
  const dbVersion = `${dbPkg.version}-unbundled.${suffix}`;
  const compatVersion = `${compatPkg.version}-unbundled.${suffix}`;

  fs.mkdirSync(out, { recursive: true });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'rtdb-pack-'));
  try {
    const dbFile = stageAndPack(
      dbSrc,
      { ...dbPkg, version: dbVersion },
      ['dist'],
      path.join(staging, 'database'),
      out
    );
    const compatFile = stageAndPack(
      compatSrc,
      {
        ...compatPkg,
        version: compatVersion,
        dependencies: {
          ...compatPkg.dependencies,
          '@firebase/database': dbVersion
        }
      },
      ['dist', 'standalone'],
      path.join(staging, 'database-compat'),
      out
    );
    const manifest = {
      commit: sha || null,
      suffix,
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
    checkModes: ['admin']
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
        checkModes: ['both', 'admin']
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
        checkModes: ['both', 'admin']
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
        checkModes: ['both', 'admin']
      }
    );
  }
  return cases;
}

function variantsFor(pm, nodeVersion) {
  const variants = [{ id: 'published' }, { id: 'prototype', prototype: true }];
  if (pm === 'yarn1' && !versionAtLeast(nodeVersion, '24.12.0')) {
    // Yarn 1 enforces engines, so below Node 24.12 it can't install today's
    // packages. This shows whether the prototype itself works there.
    variants.push({
      id: 'prototype-ignore-engines',
      prototype: true,
      ignoreEngines: true
    });
  }
  return variants;
}

/**
 * Overrides (npm, pnpm) or resolutions (Yarn) that swap in the prototype.
 * 'global' replaces every copy in the tree. 'admin-scoped' replaces only
 * firebase-admin's copy, so firebase keeps its own pinned versions.
 */
function overrideEntries(pm, mode, proto) {
  const compat = `file:${proto.compat.file}`;
  const db = `file:${proto.db.file}`;
  if (mode === 'global') {
    return { '@firebase/database-compat': compat, '@firebase/database': db };
  }
  // The prototype compat depends on exactly proto.db.version, which exists
  // only as the tarball, so a version-keyed entry matches nothing else.
  const dbKey = `@firebase/database@${proto.db.version}`;
  switch (pm) {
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

function writeFixture(dir, { pm, deps, overrides, proto }) {
  fs.mkdirSync(dir, { recursive: true });
  const pkg = {
    name: 'rtdb-install-matrix-fixture',
    version: '1.0.0',
    private: true,
    dependencies: deps
  };
  const entries = overrides ? overrideEntries(pm, overrides, proto) : null;
  if (entries && pm === 'npm') {
    pkg.overrides = entries;
  }
  if (entries && (pm === 'yarn1' || pm === 'yarn4')) {
    pkg.resolutions = entries;
  }
  if (pm === 'yarn4') {
    pkg.packageManager = `yarn@${YARN4_VERSION}`;
  }
  writeJson(path.join(dir, 'package.json'), pkg);

  // Pin the public registry in the fixture itself, so neither a machine-wide
  // config (such as a corporate registry proxy) nor the user's own config
  // decides where packages come from.
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  switch (pm) {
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
      // approves the build scripts of @firebase/util and protobufjs.
      const yaml = ['strictDepBuilds: false'];
      if (entries) {
        yaml.push('overrides:');
        for (const [key, value] of Object.entries(entries)) {
          yaml.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
        }
      }
      write('pnpm-workspace.yaml', yaml.join('\n') + '\n');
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
          'nodeLinker: node-modules',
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
    tail: lines(log).slice(-8)
  };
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

function readPrototype(tarballsDir) {
  const manifest = readJson(path.join(tarballsDir, 'manifest.json'));
  const entry = name => {
    const pkg = manifest.packages[name];
    const file = path.join(tarballsDir, pkg.file);
    if (!fs.existsSync(file)) {
      throw new Error(`Missing tarball ${file}`);
    }
    return { version: pkg.version, file };
  };
  return {
    commit: manifest.commit,
    compat: entry('@firebase/database-compat'),
    db: entry('@firebase/database')
  };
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
  const proto = readPrototype(path.resolve(requireOpt(opts, 'tarballs')));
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
    proto,
    dryRun,
    startedAt: new Date().toISOString()
  };
  const ctx = {
    pm,
    work,
    proto,
    dryRun,
    queryPm,
    cert: dryRun ? null : makeCert(path.join(work, 'tls'))
  };

  const records = [];
  const resultsFile = path.join(work, 'results.json');
  for (const kase of planCases(nodeVersion)) {
    for (const variant of variantsFor(pm, nodeVersion)) {
      console.log(`== ${kase.label} · ${variant.id}`);
      const record = runCase(kase, variant, ctx);
      records.push(record);
      console.log(`   ${summarizeRecordForLog(record)}`);
      // Keep what's done so far even if the job dies later.
      writeJson(resultsFile, { meta, records });
    }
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
      `Unexpected failures (prototype or harness): ${unexpected.map(r => r.id).join(', ')}`
    );
    return 1;
  }
  return 0;
}

function runCase(kase, variant, ctx) {
  const id = `${kase.id}--${variant.id}`;
  const root = path.join(ctx.work, 'fixtures', id);
  const record = {
    id,
    case: kase.id,
    label: kase.label,
    variant: variant.id,
    prototype: Boolean(variant.prototype),
    ignoreEngines: Boolean(variant.ignoreEngines),
    pm: ctx.pm,
    node: process.versions.node,
    fixture: path.relative(ctx.work, root),
    hasClient: kase.checkModes.includes('both'),
    overrideMode: null,
    dryRun: ctx.dryRun,
    installs: [],
    resolved: null,
    checkRuns: [],
    checks: {},
    harnessError: null
  };
  try {
    fs.rmSync(root, { recursive: true, force: true });
    for (const install of kase.installs) {
      const dir = path.join(root, install.subdir);
      const overrides =
        variant.prototype && install.prototypeOverrides
          ? install.prototypeOverrides
          : null;
      if (overrides) {
        record.overrideMode = overrides;
      }
      writeFixture(dir, {
        pm: ctx.pm,
        deps: install.deps,
        overrides,
        proto: ctx.proto
      });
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
      record.resolved = resolveSides(checkDir, root);
      for (const mode of kase.checkModes) {
        record.checkRuns.push(runCheckChild(checkDir, mode, ctx.cert, root));
      }
    }
  } catch (err) {
    record.harnessError = err.stack || String(err);
  }
  record.checks = evaluateCase(record, ctx.proto);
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
        dbDir && findPackageDir('faye-websocket', dbDir)
      ),
      adminEntry: compatDir ? classifyAdminEntry(compatDir) : null,
      paths: { compat: rel(compatDir), database: rel(dbDir) }
    };
  }
  const firebaseDir = findPackageDir('firebase', checkDir);
  if (firebaseDir) {
    const appDir = findPackageDir('@firebase/app', firebaseDir);
    const dbDir = findPackageDir('@firebase/database', firebaseDir);
    sides.client = {
      firebase: packageVersion(firebaseDir),
      '@firebase/app': packageVersion(appDir),
      '@firebase/database': packageVersion(dbDir),
      '@firebase/util': packageVersion(
        dbDir && findPackageDir('@firebase/util', dbDir)
      ),
      '@firebase/component': packageVersion(
        appDir && findPackageDir('@firebase/component', appDir)
      ),
      '@firebase/logger': packageVersion(
        appDir && findPackageDir('@firebase/logger', appDir)
      ),
      paths: { app: rel(appDir), database: rel(dbDir) }
    };
  }
  return sides;
}

function runCheckChild(checkDir, mode, cert, root) {
  // The check process ends itself after CHECK_DEADLINE_MS. The kill switch is
  // for a check process that hangs anyway, so later cases still run.
  const result = childProcess.spawnSync(
    process.execPath,
    [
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

function evaluateCase(record, proto) {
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
      checks.install = pass(`${seconds} s`);
    }
  }
  const notInstalled = skip(record.dryRun ? 'dry run' : 'not installed');

  if (!record.prototype) {
    checks.override = notApplicable();
  } else if (!installed) {
    checks.override = notInstalled;
  } else {
    const admin = (record.resolved && record.resolved.admin) || {};
    const client = (record.resolved && record.resolved.client) || {};
    const problems = [];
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
    if (
      record.overrideMode === 'admin-scoped' &&
      client['@firebase/database'] === proto.db.version
    ) {
      problems.push('firebase got the prototype @firebase/database too');
    }
    checks.override = problems.length ? fail(problems.join('; ')) : pass();
  }

  const both = record.checkRuns.find(run => run.mode === 'both');
  const adminOnly = record.checkRuns.find(run => run.mode === 'admin');
  const primary = both || adminOnly;
  checks.adminConnects = installed
    ? childCheck(primary, 'adminConnects')
    : notInstalled;
  checks.adminHeaders = installed
    ? childCheck(primary, 'adminHeaders')
    : notInstalled;
  if (record.hasClient) {
    checks.clientConnects = installed
      ? childCheck(both, 'clientConnects')
      : notInstalled;
    checks.clientNotAdmin = installed
      ? childCheck(both, 'clientNotAdmin')
      : notInstalled;
    checks.adminSideNoApp = installed
      ? childCheck(both, 'adminSideNoApp')
      : notInstalled;
    checks.adminOnlyHeaders = installed
      ? childCheck(adminOnly, 'adminHeaders')
      : notInstalled;
  }
  checks.noFirebaseApp = installed
    ? childCheck(adminOnly, 'noFirebaseApp')
    : notInstalled;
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
 * The job fails only if the prototype failed where it could be tested, or if
 * the harness itself broke. Failures in "published" rows are data about
 * today's packages.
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
  if (!record.prototype) {
    return false;
  }
  if (record.checks.install.status !== 'pass') {
    const enginesBlocked = record.installs.some(
      e => e.result && e.result.enginesBlocked
    );
    return !(record.pm === 'yarn1' && enginesBlocked && !record.ignoreEngines);
  }
  return Object.values(record.checks).some(check => check.status === 'fail');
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
  if (mode !== 'admin' && mode !== 'both') {
    throw new Error('--mode must be admin or both');
  }
  const certDir = path.resolve(requireOpt(opts, 'cert-dir'));
  const certFile = path.join(certDir, 'cert.pem');
  if (process.env.NODE_EXTRA_CA_CERTS !== certFile) {
    // Node reads NODE_EXTRA_CA_CERTS only at startup, so run again with it.
    const again = childProcess.spawnSync(
      process.execPath,
      process.argv.slice(1),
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
  const expected = mode === 'both' ? [ADMIN_NS, CLIENT_NS] : [ADMIN_NS];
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
    // WebSocket setup). finish() clears it.
    deadline = setTimeout(() => finish('deadline'), CHECK_DEADLINE_MS);
    if (mode === 'both') {
      startClient(requireFromFixture, port, result, roots, note);
    }
    startAdmin(requireFromFixture, dir, port, result, roots, note);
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
  result.sides = { admin: trackedFiles(moduleClosure(roots.admin), rel) };
  if (mode === 'both') {
    result.sides.client = trackedFiles(moduleClosure(roots.client), rel);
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
    checks.adminHeaders = problems.length ? fail(problems.join('; ')) : pass();
  }
  if (mode === 'both') {
    const client = result.connections[CLIENT_NS];
    checks.clientConnects = client
      ? pass()
      : fail('no WebSocket upgrade from the firebase client');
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
    const appOnAdminSide = result.sides.admin.filter(entry =>
      /^@firebase\/app(-compat)?$/.test(entry.package)
    );
    checks.adminSideNoApp = appOnAdminSide.length
      ? fail(
          `admin side loaded ${appOnAdminSide.map(entry => entry.file).join(', ')}`
        )
      : pass();
  } else {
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
  const admin = record.resolved && record.resolved.admin;
  if (!admin) {
    return 'n/a';
  }
  const text = escapeCell(
    `compat ${admin['@firebase/database-compat']} · database ${admin['@firebase/database']} · ${admin.adminEntry}`
  );
  return record.prototype
    ? joinCells(text, cell(record.checks.override, 'override'))
    : text;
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
  out.push(
    `Prototype tarballs: \`@firebase/database-compat@${meta.proto.compat.version}\` and \`@firebase/database@${meta.proto.db.version}\`` +
      (meta.proto.commit ? ` (commit ${meta.proto.commit.slice(0, 12)}).` : '.')
  );
  out.push(`Every fixture pins \`${meta.registry}\` in its own config files.`);
  out.push('');
  out.push(
    '**How to read this:** "published" rows show what customers get today, so their failures are data and never fail the job. ' +
      'The job fails only if the prototype failed where it could be tested (an unexpected install failure, or a failed check after a ' +
      'successful install), or if the harness broke. Yarn 1 below Node 24.12 is expected to fail on engines in the "published" and ' +
      '"prototype" rows.'
  );
  out.push('');
  out.push(
    '| Case | Variant | Registry | Install | Admin side resolved | Admin connection | Client connection (same process) | Admin-only process: no `@firebase/app` |'
  );
  out.push('|---|---|---|---|---|---|---|---|');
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
        joinCells(
          cell(c.adminConnects, 'connects'),
          cell(c.adminHeaders, 'headers'),
          c.harness && cell(c.harness, 'harness')
        ),
        record.hasClient
          ? joinCells(
              cell(c.clientConnects, 'connects'),
              cell(c.clientNotAdmin, 'not admin'),
              cell(c.adminSideNoApp, 'admin side has no @firebase/app')
            )
          : 'n/a',
        record.hasClient
          ? joinCells(
              cell(c.noFirebaseApp),
              cell(c.adminOnlyHeaders, 'headers')
            )
          : cell(c.noFirebaseApp),
        ''
      ]
        .join(' | ')
        .trim()
    );
  }
  out.push('');
  for (const record of records) {
    out.push(...renderDetails(record));
  }
  return out.join('\n');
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
    `- Fixture: ${code(record.fixture)}${record.overrideMode ? `, prototype overrides: ${record.overrideMode}` : ''}`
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
  }
  if (record.resolved) {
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
    out.push(
      `- Check (${run.mode === 'both' ? 'client + admin in one process' : 'admin-only process'}), ${run.node}, ended because ${run.finishedBecause}:`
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
    summarize: cmdSummarize
  };
  if (!commands[command]) {
    console.error(
      'Usage: db-standalone-install-matrix.js <pack|run|check|summarize> [options] (see the comment at the top)'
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
    PUBLIC_REGISTRY,
    adminVersionsFor,
    classifyAdminEntry,
    evaluateCase,
    findPackageDir,
    isUnexpectedFailure,
    makeCert,
    overrideEntries,
    planCases,
    renderSummary,
    resolveSides,
    runCheckChild,
    variantsFor,
    writeFixture
  };
}
