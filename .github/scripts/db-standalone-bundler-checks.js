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
 * Temporary experiment, not meant to be merged.
 *
 * Verifies how real server bundlers and SSR frameworks (esbuild, Webpack 5,
 * Next.js Turbopack & Webpack with output: 'standalone', and Astro SSR with
 * @astrojs/node) resolve, trace, bundle, and execute firebase-admin/database
 * alongside firebase/database with option F (@firebase/database/standalone),
 * compared against C-ext and published baselines.
 *
 * Each built server artifact is executed against a local self-signed TLS
 * server that checks the RTDB WebSocket upgrade headers (Authorization +
 * AdminNode User-Agent) and records loaded @firebase/* modules via a preload
 * hook. Next.js standalone builds are copied to an isolated directory outside
 * any parent node_modules before booting so @vercel/nft file tracing is truly
 * tested.
 *
 * Installs from the public npm registry (https://registry.npmjs.org/) on
 * GitHub-hosted runners. Refuses to install locally unless
 * --allow-local-installs is passed; --dry-run writes fixtures without
 * installing.
 */

'use strict';

const childProcess = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');

const PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
const ADMIN_VERSION = '14.6.0';
const FIREBASE_VERSION = 'latest';
const FAKE_ADMIN_TOKEN = 'bundler-check-fake-admin-token';
const ADMIN_NS = 'admin-ns';
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const BUILD_TIMEOUT_MS = 8 * 60 * 1000;
const SERVER_READY_TIMEOUT_MS = 45 * 1000;
const UPGRADE_TIMEOUT_MS = 20 * 1000;
const BOOLEAN_FLAGS = new Set(['allow-local-installs', 'dry-run']);

const VALID_BUNDLERS = ['esbuild', 'webpack', 'nextjs', 'astro'];
const DEFAULT_VARIANTS = ['f-fixes', 'c-ext-fixes', 'published'];

// ---------------------------------------------------------------------------
// CLI helpers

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

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function tailText(text, maxChars = 4000) {
  const s = String(text || '');
  return s.length <= maxChars ? s : '...\n' + s.slice(-maxChars);
}

function firstLine(err) {
  return String((err && err.message) || err).split(/\r?\n/)[0];
}

function guardInstalls(opts) {
  if (opts['dry-run'] || process.env.GITHUB_ACTIONS === 'true') {
    return;
  }
  if (!opts['allow-local-installs']) {
    throw new Error(
      'Refusing to install outside GitHub Actions. Pass --dry-run to write fixtures without installing, or --allow-local-installs where public npm is permitted.'
    );
  }
}

function readCandidates(tarballsDir) {
  const protos = {};
  for (const id of ['f', 'f-fixes', 'c-ext', 'c-ext-fixes', 'pr10799']) {
    const dir = path.join(tarballsDir, id);
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const manifest = readJson(manifestPath);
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
      label: manifest.label || id,
      commit: manifest.commit || null,
      compat: entry('@firebase/database-compat'),
      db: entry('@firebase/database')
    };
  }
  return protos;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'http_proxy',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
    'FIREBASE_DATABASE_EMULATOR_HOST',
    'npm_config_registry',
    'NPM_CONFIG_REGISTRY'
  ]) {
    delete env[key];
  }
  return {
    ...env,
    NEXT_TELEMETRY_DISABLED: '1',
    ASTRO_TELEMETRY_DISABLED: '1',
    ...extra
  };
}

function runCmd(cmd, args, { cwd, env, timeoutMs, logFile }) {
  const start = Date.now();
  const res = childProcess.spawnSync(cmd, args, {
    cwd,
    env: env || cleanEnv(),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024
  });
  const durationMs = Date.now() - start;
  const output = [
    `$ ${cmd} ${args.join(' ')}`,
    `# cwd: ${cwd}`,
    `# status: ${res.status} signal: ${res.signal || 'none'} (${durationMs}ms)`,
    '--- stdout ---',
    res.stdout || '',
    '--- stderr ---',
    res.stderr || ''
  ].join('\n');
  if (logFile) {
    writeText(logFile, output);
  }
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    signal: res.signal || null,
    error: res.error ? firstLine(res.error) : null,
    durationMs,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

function copyRecursive(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(from);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(target, to);
  } else if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from)) {
      copyRecursive(path.join(from, entry), path.join(to, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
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
  return { dir, keyFile, certFile };
}

function writeProbeScript(file) {
  writeText(
    file,
    [
      "'use strict';",
      "const fs = require('fs');",
      "const Module = require('module');",
      'const outFile = process.env.RTDB_PROBE_FILE;',
      'if (outFile) {',
      '  const orig = Module._load;',
      '  Module._load = function (request, parent) {',
      '    if (/^(@firebase\\/|faye-websocket(\\/|$))/.test(request)) {',
      '      const line = JSON.stringify({',
      '        request,',
      '        from: parent && parent.filename ? parent.filename : null',
      '      });',
      '      try {',
      "        fs.appendFileSync(outFile, line + '\\n');",
      '      } catch {}',
      '    }',
      '    return orig.apply(this, arguments);',
      '  };',
      '}',
      ''
    ].join('\n')
  );
}

function readProbeFile(file) {
  const requests = [];
  const appRequests = [];
  const dbStandaloneRequests = [];
  const fayeRequests = [];
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) {
        continue;
      }
      try {
        const entry = JSON.parse(line);
        requests.push(entry);
        if (/^@firebase\/app(-compat)?(\/|$)/.test(entry.request)) {
          appRequests.push(entry);
        }
        if (entry.request === '@firebase/database/standalone') {
          dbStandaloneRequests.push(entry);
        }
        if (/^faye-websocket(\/|$)/.test(entry.request)) {
          fayeRequests.push(entry);
        }
      } catch {
        // ignore truncated line
      }
    }
  }
  return {
    totalTrackedRequests: requests.length,
    uniqueRequests: Array.from(new Set(requests.map(r => r.request))).sort(),
    appRequests,
    dbStandaloneRequests,
    fayeRequests
  };
}

function installedVersion(dir, pkgName) {
  try {
    const pkgPath = path.join(dir, 'node_modules', ...pkgName.split('/'), 'package.json');
    if (fs.existsSync(pkgPath)) {
      return readJson(pkgPath).version;
    }
  } catch {
    // ignore
  }
  return null;
}

function readInstalledVersions(dir, extraNames = []) {
  const names = [
    'firebase-admin',
    'firebase',
    '@firebase/database',
    '@firebase/database-compat',
    'faye-websocket',
    ...extraNames
  ];
  const out = {};
  for (const name of names) {
    const ver = installedVersion(dir, name);
    if (ver) {
      out[name] = ver;
    }
  }
  return out;
}

function listTreeFiles(rootDir, maxFiles = 200) {
  const found = [];
  if (!fs.existsSync(rootDir)) {
    return found;
  }
  const walk = cur => {
    if (found.length >= maxFiles) {
      return;
    }
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (found.length >= maxFiles) {
        return;
      }
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        found.push(path.relative(rootDir, full));
      }
    }
  };
  walk(rootDir);
  return found.sort();
}

// ---------------------------------------------------------------------------
// Local TLS WebSocket server & process execution

function startTlsServer(cert) {
  const connections = {};
  const errors = [];
  const sockets = new Set();
  const waiters = new Map();

  const server = https.createServer({
    key: fs.readFileSync(cert.keyFile),
    cert: fs.readFileSync(cert.certFile)
  });

  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket) => {
    const ns =
      new URL(req.url, 'https://localhost').searchParams.get('ns') || '(none)';
    if (!connections[ns]) {
      connections[ns] = {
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
    const list = waiters.get(ns);
    if (list) {
      waiters.delete(ns);
      for (const resolve of list) {
        resolve(connections[ns]);
      }
    }
  });

  server.on('request', (req, res) => {
    errors.push(`unexpected plain HTTPS request ${req.method} ${req.url}`);
    res.destroy();
  });

  server.on('tlsClientError', err => {
    errors.push(`TLS handshake failed: ${err.message}`);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, () => {
      server.removeListener('error', reject);
      const port = server.address().port;
      resolve({
        port,
        connections,
        errors,
        waitForUpgrade(ns, timeoutMs) {
          if (connections[ns]) {
            return Promise.resolve(connections[ns]);
          }
          return new Promise(res => {
            let timer = null;
            const onConn = conn => {
              clearTimeout(timer);
              res(conn);
            };
            if (!waiters.has(ns)) {
              waiters.set(ns, []);
            }
            waiters.get(ns).push(onConn);
            timer = setTimeout(() => {
              const list = waiters.get(ns);
              if (list) {
                const idx = list.indexOf(onConn);
                if (idx >= 0) {
                  list.splice(idx, 1);
                }
              }
              res(null);
            }, timeoutMs);
          });
        },
        async close() {
          for (const s of sockets) {
            s.destroy();
          }
          await new Promise(res => server.close(() => res()));
        }
      });
    });
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        clearTimeout(killTimer);
        resolve();
      }
    };
    child.once('exit', done);
    try {
      child.kill('SIGTERM');
    } catch {
      done();
      return;
    }
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      done();
    }, 2000);
    killTimer.unref();
  });
}

function httpGetJson(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP GET timed out: ${url}`));
    });
    req.on('error', reject);
  });
}

async function runDirectBundleCheck({ scriptPath, cwd, cert, probeScript, workDir, name }) {
  const probeFile = path.join(workDir, `${name}.probe.jsonl`);
  fs.rmSync(probeFile, { force: true });
  const tls = await startTlsServer(cert);
  const stdout = [];
  const stderr = [];
  let child = null;
  try {
    child = childProcess.spawn(
      process.execPath,
      ['--require', probeScript, scriptPath],
      {
        cwd,
        env: cleanEnv({
          NODE_EXTRA_CA_CERTS: cert.certFile,
          RTDB_PROBE_FILE: probeFile,
          RTDB_TEST_URL: `https://localhost:${tls.port}?ns=${ADMIN_NS}`
        }),
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    child.stdout.on('data', d => stdout.push(d.toString('utf8')));
    child.stderr.on('data', d => stderr.push(d.toString('utf8')));

    const exitPromise = new Promise(res => {
      child.once('exit', (code, signal) => res({ exited: true, code, signal }));
    });
    const upgradePromise = tls
      .waitForUpgrade(ADMIN_NS, UPGRADE_TIMEOUT_MS)
      .then(conn => ({ exited: false, conn }));

    const first = await Promise.race([upgradePromise, exitPromise]);
    let conn = tls.connections[ADMIN_NS] || null;
    if (!conn && first.exited) {
      // Give the TLS server one micro-tick in case upgrade beat exit.
      conn = tls.connections[ADMIN_NS] || null;
    }
    const probe = readProbeFile(probeFile);
    return {
      connection: conn,
      tlsErrors: tls.errors,
      exitedEarly: first.exited ? { code: first.code, signal: first.signal } : null,
      probe,
      stdout: tailText(stdout.join(''), 2000),
      stderr: tailText(stderr.join(''), 2000)
    };
  } finally {
    await killChild(child);
    await tls.close();
  }
}

async function runHttpServerCheck({ serverScript, cwd, cert, probeScript, workDir, name }) {
  const probeFile = path.join(workDir, `${name}.probe.jsonl`);
  fs.rmSync(probeFile, { force: true });
  const tls = await startTlsServer(cert);
  const httpPort = await getFreePort();
  const stdout = [];
  const stderr = [];
  let child = null;
  try {
    child = childProcess.spawn(
      process.execPath,
      ['--require', probeScript, serverScript],
      {
        cwd,
        env: cleanEnv({
          PORT: String(httpPort),
          HOST: '127.0.0.1',
          HOSTNAME: '127.0.0.1',
          NODE_ENV: 'production',
          NODE_EXTRA_CA_CERTS: cert.certFile,
          RTDB_PROBE_FILE: probeFile
        }),
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    child.stdout.on('data', d => stdout.push(d.toString('utf8')));
    child.stderr.on('data', d => stderr.push(d.toString('utf8')));

    let childExit = null;
    const exitPromise = new Promise(res => {
      child.once('exit', (code, signal) => {
        childExit = { code, signal };
        res(childExit);
      });
    });

    // Wait for /api/health to respond 200, or fail fast if server exits.
    const readyDeadline = Date.now() + SERVER_READY_TIMEOUT_MS;
    let ready = false;
    while (Date.now() < readyDeadline && !childExit) {
      try {
        const res = await httpGetJson(`http://127.0.0.1:${httpPort}/api/health`, 2000);
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // Server still starting up.
      }
      await Promise.race([
        exitPromise,
        new Promise(res => setTimeout(res, 250))
      ]);
    }

    if (!ready) {
      return {
        serverReady: false,
        httpResponse: null,
        connection: null,
        tlsErrors: tls.errors,
        exitedEarly: childExit,
        probe: readProbeFile(probeFile),
        stdout: tailText(stdout.join(''), 2500),
        stderr: tailText(stderr.join(''), 2500)
      };
    }

    const dbUrl = `https://localhost:${tls.port}?ns=${ADMIN_NS}`;
    const rtdbEndpoint = `http://127.0.0.1:${httpPort}/api/rtdb?url=${encodeURIComponent(dbUrl)}`;
    let httpResponse = null;
    try {
      httpResponse = await httpGetJson(rtdbEndpoint, 15000);
    } catch (err) {
      httpResponse = { status: null, error: firstLine(err), body: '' };
    }

    const upgradePromise = tls
      .waitForUpgrade(ADMIN_NS, UPGRADE_TIMEOUT_MS)
      .then(conn => ({ conn }));
    await Promise.race([upgradePromise, exitPromise]);

    return {
      serverReady: true,
      httpResponse,
      connection: tls.connections[ADMIN_NS] || null,
      tlsErrors: tls.errors,
      exitedEarly: childExit,
      probe: readProbeFile(probeFile),
      stdout: tailText(stdout.join(''), 2500),
      stderr: tailText(stderr.join(''), 2500)
    };
  } finally {
    await killChild(child);
    await tls.close();
  }
}

function evaluateRuntime(runtime, variant, staticCheck = null) {
  const failures = [];
  if (runtime.serverReady === false) {
    failures.push('server failed to become ready');
  }
  if (runtime.httpResponse && runtime.httpResponse.status !== 200) {
    failures.push(
      `HTTP /api/rtdb returned ${runtime.httpResponse.status || runtime.httpResponse.error}`
    );
  }
  const conn = runtime.connection;
  if (!conn) {
    failures.push('no RTDB WebSocket upgrade received');
  } else {
    if (conn.authorization !== `Bearer ${FAKE_ADMIN_TOKEN}`) {
      failures.push(`bad Authorization header: ${JSON.stringify(conn.authorization)}`);
    }
    if (!/AdminNode/.test(conn.userAgent || '')) {
      failures.push(`missing AdminNode User-Agent: ${JSON.stringify(conn.userAgent)}`);
    }
  }
  if (runtime.probe && runtime.probe.appRequests.length > 0) {
    failures.push(
      `admin path requested @firebase/app: ${runtime.probe.appRequests.map(r => r.request).join(', ')}`
    );
  }
  if (staticCheck && staticCheck.errors && staticCheck.errors.length > 0) {
    failures.push(...staticCheck.errors);
  }
  return {
    ok: failures.length === 0,
    expectedFailure: variant === 'published',
    failures
  };
}

// ---------------------------------------------------------------------------
// Shared fixture installation helpers

function writeNpmFixtureBase(dir, { name, type, deps, proto }) {
  const pkg = {
    name,
    version: '1.0.0',
    private: true,
    dependencies: deps
  };
  if (type) {
    pkg.type = type;
  }
  if (proto) {
    pkg.overrides = {
      '@firebase/database-compat': `file:${proto.compat.file}`,
      '@firebase/database': `file:${proto.db.file}`
    };
  }
  writeJson(path.join(dir, 'package.json'), pkg);
  writeText(
    path.join(dir, '.npmrc'),
    `registry=${PUBLIC_REGISTRY}\naudit=false\nfund=false\nupdate-notifier=false\n`
  );
}

function writePnpmStrictFixtureBase(dir, { name, deps, proto }) {
  writeJson(path.join(dir, 'package.json'), {
    name,
    version: '1.0.0',
    private: true,
    dependencies: deps
  });
  writeText(path.join(dir, '.npmrc'), `registry=${PUBLIC_REGISTRY}\n`);
  const yaml = ['strictDepBuilds: false', 'hoist: false'];
  if (proto) {
    yaml.push('overrides:');
    yaml.push(`  "@firebase/database-compat": ${JSON.stringify(`file:${proto.compat.file}`)}`);
    yaml.push(`  "@firebase/database": ${JSON.stringify(`file:${proto.db.file}`)}`);
  }
  writeText(path.join(dir, 'pnpm-workspace.yaml'), yaml.join('\n') + '\n');
}

function installNpm(dir, logFile) {
  return runCmd('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: dir,
    timeoutMs: INSTALL_TIMEOUT_MS,
    logFile
  });
}

function installPnpm(dir, logFile) {
  return runCmd('pnpm', ['install', '--no-frozen-lockfile'], {
    cwd: dir,
    timeoutMs: INSTALL_TIMEOUT_MS,
    logFile
  });
}

const ADMIN_ENTRY_MJS = [
  "import { initializeApp } from 'firebase-admin/app';",
  "import { getDatabase } from 'firebase-admin/database';",
  '',
  'const databaseURL = process.env.RTDB_TEST_URL;',
  'if (!databaseURL) {',
  "  throw new Error('Missing RTDB_TEST_URL');",
  '}',
  'const app = initializeApp(',
  '  {',
  '    credential: {',
  '      getAccessToken: async () => ({',
  `        access_token: ${JSON.stringify(FAKE_ADMIN_TOKEN)},`,
  '        expires_in: 3600',
  '      })',
  '    },',
  '    databaseURL',
  '  },',
  "  'bundler-check-admin'",
  ');',
  "getDatabase(app).ref('probe').on('value', () => {}, err => {",
  "  console.error('admin listener error:', err);",
  '});',
  ''
].join('\n');

const CLIENT_ENTRY_MJS = [
  "import { initializeApp } from 'firebase/app';",
  "import { getDatabase, ref } from 'firebase/database';",
  '',
  'export function initClient() {',
  '  const app = initializeApp({',
  "    apiKey: 'fake',",
  "    projectId: 'demo-bundler-check',",
  "    databaseURL: 'https://demo-bundler-check.firebaseio.com'",
  '  });',
  "  return ref(getDatabase(app), 'probe');",
  '}',
  ''
].join('\n');

// ---------------------------------------------------------------------------
// Bundler 1: esbuild (CJS, ESM, and pnpm strict CJS)

function inspectEsbuildMetafile(metaPath, variant) {
  const meta = readJson(metaPath);
  const inputs = Object.keys(meta.inputs || {});
  const firebaseInputs = inputs
    .filter(p => p.includes('@firebase/') || p.includes('faye-websocket'))
    .sort();
  const hasApp = firebaseInputs.some(p => /@firebase\/app(-compat)?\//.test(p));
  const hasBrowserDb = firebaseInputs.some(p =>
    p.includes('@firebase/database/dist/index.esm.js')
  );
  const hasDbStandalone = firebaseInputs.some(p =>
    p.includes('@firebase/database/dist/index.standalone.js')
  );
  const hasFaye = firebaseInputs.some(p => p.includes('faye-websocket'));
  const errors = [];
  if (hasApp) {
    errors.push('esbuild bundled @firebase/app into admin output');
  }
  if (hasBrowserDb) {
    errors.push('esbuild resolved browser @firebase/database/dist/index.esm.js');
  }
  if ((variant === 'f' || variant === 'f-fixes') && !hasDbStandalone) {
    errors.push('esbuild did not resolve @firebase/database/dist/index.standalone.js');
  }
  if ((variant === 'f' || variant === 'f-fixes' || variant === 'c-ext' || variant === 'c-ext-fixes') && !hasFaye) {
    errors.push('esbuild did not bundle faye-websocket');
  }
  return {
    totalInputs: inputs.length,
    firebaseInputs,
    hasApp,
    hasBrowserDb,
    hasDbStandalone,
    hasFaye,
    errors
  };
}

async function runEsbuild(variants, protos, ctx) {
  const results = [];
  for (const variant of variants) {
    const proto = variant === 'published' ? null : protos[variant];
    const npmDir = path.join(ctx.workDir, `esbuild-${variant}-npm`);
    writeNpmFixtureBase(npmDir, {
      name: `rtdb-esbuild-${variant}`,
      deps: {
        'firebase-admin': ADMIN_VERSION,
        firebase: FIREBASE_VERSION,
        esbuild: 'latest'
      },
      proto
    });
    writeText(path.join(npmDir, 'entry.mjs'), ADMIN_ENTRY_MJS);

    const pnpmDir = path.join(ctx.workDir, `esbuild-${variant}-pnpm-strict`);
    writePnpmStrictFixtureBase(pnpmDir, {
      name: `rtdb-esbuild-pnpm-${variant}`,
      deps: {
        'firebase-admin': ADMIN_VERSION,
        firebase: FIREBASE_VERSION,
        esbuild: 'latest'
      },
      proto
    });
    writeText(path.join(pnpmDir, 'entry.mjs'), ADMIN_ENTRY_MJS);

    if (ctx.dryRun) {
      results.push({ bundler: 'esbuild', case: 'esbuild-cjs', variant, dryRun: true });
      results.push({ bundler: 'esbuild', case: 'esbuild-esm', variant, dryRun: true });
      results.push({ bundler: 'esbuild', case: 'esbuild-cjs-pnpm-strict', variant, dryRun: true });
      continue;
    }

    const npmInstall = installNpm(npmDir, path.join(npmDir, 'install.log'));
    const npmVersions = readInstalledVersions(npmDir, ['esbuild']);
    const esbuildBin = path.join(npmDir, 'node_modules', '.bin', 'esbuild');

    // Case 1: esbuild CJS (npm)
    {
      const rec = {
        bundler: 'esbuild',
        case: 'esbuild-cjs',
        variant,
        versions: npmVersions,
        install: { ok: npmInstall.ok, durationMs: npmInstall.durationMs }
      };
      if (!npmInstall.ok) {
        rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['npm install failed'] };
      } else {
        const build = runCmd(
          esbuildBin,
          [
            'entry.mjs',
            '--bundle',
            '--platform=node',
            '--format=cjs',
            '--outfile=dist/out.cjs',
            '--metafile=dist/meta-cjs.json'
          ],
          { cwd: npmDir, timeoutMs: BUILD_TIMEOUT_MS, logFile: path.join(npmDir, 'build-cjs.log') }
        );
        rec.build = { ok: build.ok, durationMs: build.durationMs, stderr: tailText(build.stderr, 1500) };
        if (!build.ok) {
          rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['esbuild cjs build failed'] };
        } else {
          rec.static = inspectEsbuildMetafile(path.join(npmDir, 'dist', 'meta-cjs.json'), variant);
          rec.runtime = await runDirectBundleCheck({
            scriptPath: path.join(npmDir, 'dist', 'out.cjs'),
            cwd: npmDir,
            cert: ctx.cert,
            probeScript: ctx.probeScript,
            workDir: npmDir,
            name: 'cjs'
          });
          rec.eval = evaluateRuntime(rec.runtime, variant, rec.static);
        }
      }
      results.push(rec);
    }

    // Case 2: esbuild ESM (npm)
    {
      const rec = {
        bundler: 'esbuild',
        case: 'esbuild-esm',
        variant,
        versions: npmVersions,
        install: { ok: npmInstall.ok, durationMs: npmInstall.durationMs }
      };
      if (!npmInstall.ok) {
        rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['npm install failed'] };
      } else {
        const build = runCmd(
          esbuildBin,
          [
            'entry.mjs',
            '--bundle',
            '--platform=node',
            '--format=esm',
            '--outfile=dist/out.mjs',
            '--metafile=dist/meta-esm.json',
            '--banner:js=import { createRequire as __rtdbCreateRequire } from "module"; const require = __rtdbCreateRequire(import.meta.url);'
          ],
          { cwd: npmDir, timeoutMs: BUILD_TIMEOUT_MS, logFile: path.join(npmDir, 'build-esm.log') }
        );
        rec.build = { ok: build.ok, durationMs: build.durationMs, stderr: tailText(build.stderr, 1500) };
        if (!build.ok) {
          rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['esbuild esm build failed'] };
        } else {
          rec.static = inspectEsbuildMetafile(path.join(npmDir, 'dist', 'meta-esm.json'), variant);
          rec.runtime = await runDirectBundleCheck({
            scriptPath: path.join(npmDir, 'dist', 'out.mjs'),
            cwd: npmDir,
            cert: ctx.cert,
            probeScript: ctx.probeScript,
            workDir: npmDir,
            name: 'esm'
          });
          rec.eval = evaluateRuntime(rec.runtime, variant, rec.static);
        }
      }
      results.push(rec);
    }

    // Case 3: esbuild CJS under pnpm strict (hoist=false)
    {
      const pnpmInstall = installPnpm(pnpmDir, path.join(pnpmDir, 'install.log'));
      const pnpmVersions = readInstalledVersions(pnpmDir, ['esbuild']);
      const rec = {
        bundler: 'esbuild',
        case: 'esbuild-cjs-pnpm-strict',
        variant,
        versions: pnpmVersions,
        install: { ok: pnpmInstall.ok, durationMs: pnpmInstall.durationMs }
      };
      if (!pnpmInstall.ok) {
        rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['pnpm install failed'] };
      } else {
        const pnpmEsbuildBin = path.join(pnpmDir, 'node_modules', '.bin', 'esbuild');
        const build = runCmd(
          pnpmEsbuildBin,
          [
            'entry.mjs',
            '--bundle',
            '--platform=node',
            '--format=cjs',
            '--outfile=dist/out.cjs',
            '--metafile=dist/meta-cjs.json'
          ],
          { cwd: pnpmDir, timeoutMs: BUILD_TIMEOUT_MS, logFile: path.join(pnpmDir, 'build-cjs.log') }
        );
        rec.build = { ok: build.ok, durationMs: build.durationMs, stderr: tailText(build.stderr, 1500) };
        if (!build.ok) {
          rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['esbuild pnpm-strict build failed'] };
        } else {
          rec.static = inspectEsbuildMetafile(path.join(pnpmDir, 'dist', 'meta-cjs.json'), variant);
          rec.runtime = await runDirectBundleCheck({
            scriptPath: path.join(pnpmDir, 'dist', 'out.cjs'),
            cwd: pnpmDir,
            cert: ctx.cert,
            probeScript: ctx.probeScript,
            workDir: pnpmDir,
            name: 'pnpm-cjs'
          });
          rec.eval = evaluateRuntime(rec.runtime, variant, rec.static);
        }
      }
      results.push(rec);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Bundler 2: Webpack 5 (Node admin bundle + Web client bundle)

const WEBPACK_RUNNER_CJS = [
  "'use strict';",
  "const fs = require('fs');",
  "const path = require('path');",
  "const webpack = require('webpack');",
  '',
  'function runOne(config, statsFile) {',
  '  return new Promise((resolve, reject) => {',
  '    webpack(config, (err, stats) => {',
  '      if (err) return reject(err);',
  '      const json = stats.toJson({ errors: true, warnings: true, modules: true });',
  '      fs.mkdirSync(path.dirname(statsFile), { recursive: true });',
  '      fs.writeFileSync(statsFile, JSON.stringify({',
  '        errors: (json.errors || []).map(e => e.message || String(e)),',
  '        warnings: (json.warnings || []).map(w => w.message || String(w)),',
  '        modules: (json.modules || []).map(m => m.nameForCondition || m.name).filter(Boolean)',
  '      }, null, 2));',
  '      if (stats.hasErrors()) {',
  "        return reject(new Error((json.errors || []).map(e => e.message).join('\\n')));",
  '      }',
  '      resolve();',
  '    });',
  '  });',
  '}',
  '',
  '(async () => {',
  '  const mode = process.argv[2];',
  "  if (mode === 'admin') {",
  '    await runOne({',
  "      mode: 'production',",
  "      target: 'node',",
  "      entry: './entry-admin.mjs',",
  '      output: {',
  "        path: path.resolve(__dirname, 'dist'),",
  "        filename: 'admin.cjs',",
  "        library: { type: 'commonjs2' }",
  '      }',
  "    }, path.resolve(__dirname, 'dist', 'stats-admin.json'));",
  "  } else if (mode === 'client') {",
  '    await runOne({',
  "      mode: 'production',",
  "      target: 'web',",
  "      entry: './entry-client.mjs',",
  '      output: {',
  "        path: path.resolve(__dirname, 'dist'),",
  "        filename: 'client.js'",
  '      }',
  "    }, path.resolve(__dirname, 'dist', 'stats-client.json'));",
  '  } else {',
  "    throw new Error('Unknown mode: ' + mode);",
  '  }',
  '})().catch(err => {',
  '  console.error(err);',
  '  process.exit(1);',
  '});',
  ''
].join('\n');

function inspectWebpackStats(statsPath, variant) {
  const stats = readJson(statsPath);
  const modules = stats.modules || [];
  const firebaseModules = Array.from(
    new Set(modules.filter(m => m.includes('@firebase/') || m.includes('faye-websocket')))
  ).sort();
  const hasApp = firebaseModules.some(p => /@firebase\/app(-compat)?\//.test(p));
  const hasBrowserDb = firebaseModules.some(p =>
    p.includes('@firebase/database/dist/index.esm.js')
  );
  const hasDbStandalone = firebaseModules.some(p =>
    p.includes('@firebase/database/dist/index.standalone.js')
  );
  const hasFaye = firebaseModules.some(p => p.includes('faye-websocket'));
  const errors = [];
  if (hasApp) {
    errors.push('webpack bundled @firebase/app into admin output');
  }
  if (hasBrowserDb) {
    errors.push('webpack resolved browser @firebase/database/dist/index.esm.js');
  }
  if ((variant === 'f' || variant === 'f-fixes') && !hasDbStandalone) {
    errors.push('webpack did not resolve @firebase/database/dist/index.standalone.js');
  }
  if ((variant === 'f' || variant === 'f-fixes' || variant === 'c-ext' || variant === 'c-ext-fixes') && !hasFaye) {
    errors.push('webpack did not bundle faye-websocket');
  }
  return {
    warningCount: (stats.warnings || []).length,
    warningsSample: (stats.warnings || []).slice(0, 5),
    firebaseModules,
    hasApp,
    hasBrowserDb,
    hasDbStandalone,
    hasFaye,
    errors
  };
}

async function runWebpack(variants, protos, ctx) {
  const results = [];
  for (const variant of variants) {
    const proto = variant === 'published' ? null : protos[variant];
    const dir = path.join(ctx.workDir, `webpack-${variant}`);
    writeNpmFixtureBase(dir, {
      name: `rtdb-webpack-${variant}`,
      deps: {
        'firebase-admin': ADMIN_VERSION,
        firebase: FIREBASE_VERSION,
        webpack: '^5.0.0'
      },
      proto
    });
    writeText(path.join(dir, 'entry-admin.mjs'), ADMIN_ENTRY_MJS);
    writeText(path.join(dir, 'entry-client.mjs'), CLIENT_ENTRY_MJS);
    writeText(path.join(dir, 'build.cjs'), WEBPACK_RUNNER_CJS);

    if (ctx.dryRun) {
      results.push({ bundler: 'webpack', case: 'webpack-node-cjs', variant, dryRun: true });
      results.push({ bundler: 'webpack', case: 'webpack-web-client', variant, dryRun: true });
      continue;
    }

    const install = installNpm(dir, path.join(dir, 'install.log'));
    const versions = readInstalledVersions(dir, ['webpack']);

    // Case 1: webpack Node CJS admin bundle
    {
      const rec = {
        bundler: 'webpack',
        case: 'webpack-node-cjs',
        variant,
        versions,
        install: { ok: install.ok, durationMs: install.durationMs }
      };
      if (!install.ok) {
        rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['npm install failed'] };
      } else {
        const build = runCmd(process.execPath, ['build.cjs', 'admin'], {
          cwd: dir,
          timeoutMs: BUILD_TIMEOUT_MS,
          logFile: path.join(dir, 'build-admin.log')
        });
        rec.build = { ok: build.ok, durationMs: build.durationMs, stderr: tailText(build.stderr, 1500) };
        if (!build.ok) {
          rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['webpack admin build failed'] };
        } else {
          rec.static = inspectWebpackStats(path.join(dir, 'dist', 'stats-admin.json'), variant);
          rec.runtime = await runDirectBundleCheck({
            scriptPath: path.join(dir, 'dist', 'admin.cjs'),
            cwd: dir,
            cert: ctx.cert,
            probeScript: ctx.probeScript,
            workDir: dir,
            name: 'admin'
          });
          rec.eval = evaluateRuntime(rec.runtime, variant, rec.static);
        }
      }
      results.push(rec);
    }

    // Case 2: webpack Web client bundle (verifies ./standalone doesn't affect web)
    {
      const rec = {
        bundler: 'webpack',
        case: 'webpack-web-client',
        variant,
        versions,
        install: { ok: install.ok, durationMs: install.durationMs }
      };
      if (!install.ok) {
        rec.eval = { ok: false, expectedFailure: false, failures: ['npm install failed'] };
      } else {
        const build = runCmd(process.execPath, ['build.cjs', 'client'], {
          cwd: dir,
          timeoutMs: BUILD_TIMEOUT_MS,
          logFile: path.join(dir, 'build-client.log')
        });
        rec.build = { ok: build.ok, durationMs: build.durationMs, stderr: tailText(build.stderr, 1500) };
        const failures = [];
        if (!build.ok) {
          failures.push('webpack web client build failed');
        } else {
          const stats = readJson(path.join(dir, 'dist', 'stats-client.json'));
          const mods = (stats.modules || []).filter(m => m.includes('@firebase/database'));
          rec.static = { databaseModules: Array.from(new Set(mods)).sort() };
          if (mods.some(m => m.includes('index.standalone'))) {
            failures.push('webpack web client unexpectedly resolved index.standalone');
          }
          if (!mods.some(m => m.includes('index.esm.js'))) {
            failures.push('webpack web client did not resolve index.esm.js');
          }
        }
        rec.eval = { ok: failures.length === 0, expectedFailure: false, failures };
      }
      results.push(rec);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Bundler 3: Next.js (Turbopack standalone + Webpack standalone, isolated!)

function writeNextApp(dir) {
  writeText(
    path.join(dir, 'next.config.mjs'),
    [
      "import path from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      'const __dirname = path.dirname(fileURLToPath(import.meta.url));',
      'export default {',
      "  output: 'standalone',",
      '  outputFileTracingRoot: __dirname',
      '};',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'app', 'layout.jsx'),
    [
      'export default function RootLayout({ children }) {',
      '  return (',
      '    <html lang="en">',
      '      <body>{children}</body>',
      '    </html>',
      '  );',
      '}',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'app', 'page.jsx'),
    [
      "'use client';",
      "import { useEffect } from 'react';",
      "import { initializeApp } from 'firebase/app';",
      "import { getDatabase, ref } from 'firebase/database';",
      '',
      'export default function Page() {',
      '  useEffect(() => {',
      '    if (typeof window !== "undefined" && window.__neverRun) {',
      '      const app = initializeApp({ apiKey: "fake", projectId: "demo", databaseURL: "https://demo.firebaseio.com" });',
      '      ref(getDatabase(app), "probe");',
      '    }',
      '  }, []);',
      '  return <main>next-rtdb-check</main>;',
      '}',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'app', 'api', 'health', 'route.js'),
    [
      "export const dynamic = 'force-dynamic';",
      'export async function GET() {',
      '  return Response.json({ ok: true });',
      '}',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'app', 'api', 'rtdb', 'route.js'),
    [
      "import { initializeApp } from 'firebase-admin/app';",
      "import { getDatabase } from 'firebase-admin/database';",
      '',
      "export const dynamic = 'force-dynamic';",
      '',
      'export async function GET(request) {',
      '  const { searchParams } = new URL(request.url);',
      "  const databaseURL = searchParams.get('url');",
      '  if (!databaseURL) {',
      "    return Response.json({ error: 'missing url' }, { status: 400 });",
      '  }',
      '  const app = initializeApp(',
      '    {',
      '      credential: {',
      '        getAccessToken: async () => ({',
      `          access_token: ${JSON.stringify(FAKE_ADMIN_TOKEN)},`,
      '          expires_in: 3600',
      '        })',
      '      },',
      '      databaseURL',
      '    },',
      "    'next-rtdb-' + Date.now() + '-' + Math.random().toString(36).slice(2)",
      '  );',
      "  getDatabase(app).ref('probe').on('value', () => {});",
      '  return Response.json({ ok: true });',
      '}',
      ''
    ].join('\n')
  );
}

function findStandaloneServer(standaloneDir) {
  const direct = path.join(standaloneDir, 'server.js');
  if (fs.existsSync(direct)) {
    return direct;
  }
  const queue = [standaloneDir];
  while (queue.length) {
    const cur = queue.shift();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.next') {
        continue;
      }
      const full = path.join(cur, entry.name);
      if (entry.isFile() && entry.name === 'server.js') {
        return full;
      }
      if (entry.isDirectory()) {
        queue.push(full);
      }
    }
  }
  return null;
}

function inspectTracedNodeModules(isolatedDir) {
  const nm = path.join(isolatedDir, 'node_modules');
  return {
    firebaseFiles: listTreeFiles(path.join(nm, '@firebase'), 120),
    fayeFiles: listTreeFiles(path.join(nm, 'faye-websocket'), 40),
    hasDbStandalone: fs.existsSync(
      path.join(nm, '@firebase', 'database', 'dist', 'index.standalone.js')
    ),
    hasDbStandaloneStub: fs.existsSync(
      path.join(nm, '@firebase', 'database', 'standalone', 'package.json')
    ),
    hasFaye: fs.existsSync(path.join(nm, 'faye-websocket', 'package.json'))
  };
}

async function runNextjs(variants, protos, ctx) {
  const results = [];
  // Put isolated standalone copies in os.tmpdir() so NO ancestor directory has node_modules.
  const isolatedBase = fs.mkdtempSync(path.join(os.tmpdir(), 'rtdb-next-isolated-'));
  try {
    for (const variant of variants) {
      const proto = variant === 'published' ? null : protos[variant];
      const dir = path.join(ctx.workDir, `nextjs-${variant}`);
      writeNpmFixtureBase(dir, {
        name: `rtdb-nextjs-${variant}`,
        deps: {
          next: 'latest',
          react: 'latest',
          'react-dom': 'latest',
          firebase: FIREBASE_VERSION,
          'firebase-admin': ADMIN_VERSION
        },
        proto
      });
      writeNextApp(dir);

      const modes = [
        { caseName: 'next-turbopack-standalone', buildArgs: ['build'] },
        { caseName: 'next-webpack-standalone', buildArgs: ['build', '--webpack'] }
      ];

      if (ctx.dryRun) {
        for (const m of modes) {
          results.push({ bundler: 'nextjs', case: m.caseName, variant, dryRun: true });
        }
        continue;
      }

      const install = installNpm(dir, path.join(dir, 'install.log'));
      const versions = readInstalledVersions(dir, ['next', 'react']);
      const nextBin = path.join(dir, 'node_modules', '.bin', 'next');

      for (const m of modes) {
        const rec = {
          bundler: 'nextjs',
          case: m.caseName,
          variant,
          versions,
          install: { ok: install.ok, durationMs: install.durationMs }
        };
        if (!install.ok) {
          rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['npm install failed'] };
          results.push(rec);
          continue;
        }
        fs.rmSync(path.join(dir, '.next'), { recursive: true, force: true });
        const build = runCmd(nextBin, m.buildArgs, {
          cwd: dir,
          timeoutMs: BUILD_TIMEOUT_MS,
          logFile: path.join(dir, `${m.caseName}-build.log`)
        });
        rec.build = {
          ok: build.ok,
          durationMs: build.durationMs,
          stderr: tailText(build.stderr, 1500)
        };
        if (!build.ok) {
          rec.eval = {
            ok: false,
            expectedFailure: variant === 'published',
            failures: [`${m.caseName} build failed`]
          };
          results.push(rec);
          continue;
        }
        const standaloneSrc = path.join(dir, '.next', 'standalone');
        const isolatedDir = path.join(isolatedBase, `${variant}-${m.caseName}`);
        fs.rmSync(isolatedDir, { recursive: true, force: true });
        copyRecursive(standaloneSrc, isolatedDir);
        const serverScript = findStandaloneServer(isolatedDir);
        rec.traced = inspectTracedNodeModules(isolatedDir);
        if (!serverScript) {
          rec.eval = {
            ok: false,
            expectedFailure: variant === 'published',
            failures: ['no server.js found in .next/standalone']
          };
          results.push(rec);
          continue;
        }
        rec.runtime = await runHttpServerCheck({
          serverScript,
          cwd: path.dirname(serverScript),
          cert: ctx.cert,
          probeScript: ctx.probeScript,
          workDir: dir,
          name: m.caseName
        });
        rec.eval = evaluateRuntime(rec.runtime, variant);
        results.push(rec);
      }
    }
  } finally {
    fs.rmSync(isolatedBase, { recursive: true, force: true });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Bundler 4: Astro SSR (@astrojs/node standalone, default + ssr.noExternal)

function writeAstroApp(dir) {
  writeText(
    path.join(dir, 'src', 'pages', 'index.astro'),
    [
      '---',
      '---',
      '<html>',
      '  <body>',
      '    <main>astro-rtdb-check</main>',
      '    <script>',
      "      import { initializeApp } from 'firebase/app';",
      "      import { getDatabase, ref } from 'firebase/database';",
      "      globalThis['__rtdbClient'] = { initializeApp, getDatabase, ref };",
      '    </script>',
      '  </body>',
      '</html>',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'src', 'pages', 'api', 'health.js'),
    [
      'export const prerender = false;',
      'export function GET() {',
      '  return new Response(JSON.stringify({ ok: true }), {',
      "    headers: { 'content-type': 'application/json' }",
      '  });',
      '}',
      ''
    ].join('\n')
  );
  writeText(
    path.join(dir, 'src', 'pages', 'api', 'rtdb.js'),
    [
      "import { initializeApp } from 'firebase-admin/app';",
      "import { getDatabase } from 'firebase-admin/database';",
      '',
      'export const prerender = false;',
      '',
      'export async function GET({ request }) {',
      "  const databaseURL = new URL(request.url).searchParams.get('url');",
      '  if (!databaseURL) {',
      "    return new Response(JSON.stringify({ error: 'missing url' }), { status: 400 });",
      '  }',
      '  const app = initializeApp(',
      '    {',
      '      credential: {',
      '        getAccessToken: async () => ({',
      `          access_token: ${JSON.stringify(FAKE_ADMIN_TOKEN)},`,
      '          expires_in: 3600',
      '        })',
      '      },',
      '      databaseURL',
      '    },',
      "    'astro-rtdb-' + Date.now() + '-' + Math.random().toString(36).slice(2)",
      '  );',
      "  getDatabase(app).ref('probe').on('value', () => {});",
      '  return new Response(JSON.stringify({ ok: true }), {',
      "    headers: { 'content-type': 'application/json' }",
      '  });',
      '}',
      ''
    ].join('\n')
  );
}

function astroConfigText(noExternal) {
  const lines = [
    "import { defineConfig } from 'astro/config';",
    "import node from '@astrojs/node';",
    '',
    'export default defineConfig({',
    "  output: 'server',",
    "  adapter: node({ mode: 'standalone' })"
  ];
  if (noExternal) {
    lines[lines.length - 1] += ',';
    lines.push('  vite: {');
    lines.push('    ssr: {');
    lines.push(
      "      noExternal: ['firebase-admin', '@firebase/database-compat', '@firebase/database']"
    );
    lines.push('    }');
    lines.push('  }');
  }
  lines.push('});', '');
  return lines.join('\n');
}

async function runAstro(variants, protos, ctx) {
  const results = [];
  for (const variant of variants) {
    const proto = variant === 'published' ? null : protos[variant];
    const dir = path.join(ctx.workDir, `astro-${variant}`);
    writeNpmFixtureBase(dir, {
      name: `rtdb-astro-${variant}`,
      type: 'module',
      deps: {
        astro: 'latest',
        '@astrojs/node': 'latest',
        firebase: FIREBASE_VERSION,
        'firebase-admin': ADMIN_VERSION
      },
      proto
    });
    writeAstroApp(dir);

    const modes = [
      { caseName: 'astro-node-standalone', noExternal: false },
      { caseName: 'astro-node-noexternal', noExternal: true }
    ];

    if (ctx.dryRun) {
      writeText(path.join(dir, 'astro.config.mjs'), astroConfigText(false));
      for (const m of modes) {
        results.push({ bundler: 'astro', case: m.caseName, variant, dryRun: true });
      }
      continue;
    }

    const install = installNpm(dir, path.join(dir, 'install.log'));
    const versions = readInstalledVersions(dir, ['astro', '@astrojs/node']);
    const astroBin = path.join(dir, 'node_modules', '.bin', 'astro');

    for (const m of modes) {
      const rec = {
        bundler: 'astro',
        case: m.caseName,
        variant,
        versions,
        install: { ok: install.ok, durationMs: install.durationMs }
      };
      if (!install.ok) {
        rec.eval = { ok: false, expectedFailure: variant === 'published', failures: ['npm install failed'] };
        results.push(rec);
        continue;
      }
      writeText(path.join(dir, 'astro.config.mjs'), astroConfigText(m.noExternal));
      fs.rmSync(path.join(dir, 'dist'), { recursive: true, force: true });
      fs.rmSync(path.join(dir, '.astro'), { recursive: true, force: true });
      const build = runCmd(astroBin, ['build'], {
        cwd: dir,
        timeoutMs: BUILD_TIMEOUT_MS,
        logFile: path.join(dir, `${m.caseName}-build.log`)
      });
      rec.build = {
        ok: build.ok,
        durationMs: build.durationMs,
        stderr: tailText(build.stderr, 1500)
      };
      if (!build.ok) {
        rec.eval = {
          ok: false,
          expectedFailure: variant === 'published',
          failures: [`${m.caseName} build failed`]
        };
        results.push(rec);
        continue;
      }
      const entryScript = path.join(dir, 'dist', 'server', 'entry.mjs');
      if (!fs.existsSync(entryScript)) {
        rec.eval = {
          ok: false,
          expectedFailure: variant === 'published',
          failures: ['dist/server/entry.mjs not produced']
        };
        results.push(rec);
        continue;
      }
      rec.runtime = await runHttpServerCheck({
        serverScript: entryScript,
        cwd: dir,
        cert: ctx.cert,
        probeScript: ctx.probeScript,
        workDir: dir,
        name: m.caseName
      });
      rec.eval = evaluateRuntime(rec.runtime, variant);
      results.push(rec);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Summary rendering

function renderSummary(meta, results) {
  const out = [];
  out.push(`# RTDB Standalone Bundler Checks: \`${meta.bundler}\` (Node ${meta.node})`);
  out.push('');
  out.push('| Case | Variant | Install | Build | Runtime / WS Headers | `@firebase/app` | Verdict |');
  out.push('|---|---|---|---|---|---|---|');
  for (const r of results) {
    if (r.dryRun) {
      out.push(`| \`${r.case}\` | \`${r.variant}\` | dry-run | dry-run | dry-run | dry-run | dry-run |`);
      continue;
    }
    const inst = r.install && r.install.ok ? `OK (${(r.install.durationMs / 1000).toFixed(1)}s)` : 'FAIL';
    const bld = !r.build ? '-' : r.build.ok ? `OK (${(r.build.durationMs / 1000).toFixed(1)}s)` : 'FAIL';
    let ws = '-';
    let app = '-';
    if (r.runtime) {
      const c = r.runtime.connection;
      if (!c) {
        ws = r.runtime.serverReady === false ? 'server failed' : 'no upgrade';
      } else {
        const auth = c.authorization === `Bearer ${FAKE_ADMIN_TOKEN}` ? 'Auth OK' : `Auth=${c.authorization}`;
        const ua = /AdminNode/.test(c.userAgent || '') ? 'AdminNode OK' : `UA=${c.userAgent}`;
        ws = `${auth}, ${ua}`;
      }
      app = r.runtime.probe && r.runtime.probe.appRequests.length === 0 ? '0' : `${r.runtime.probe.appRequests.length} req`;
    }
    const ev = r.eval || { ok: false, failures: ['no verdict'] };
    const verdict = ev.ok
      ? 'PASS'
      : ev.expectedFailure
        ? `EXPECTED FAIL (${ev.failures.join('; ')})`
        : `FAIL (${ev.failures.join('; ')})`;
    out.push(`| \`${r.case}\` | \`${r.variant}\` | ${inst} | ${bld} | ${ws} | ${app} | ${verdict} |`);
  }
  out.push('');
  return out.join('\n');
}

async function cmdRun(opts) {
  guardInstalls(opts);
  const bundler = requireOpt(opts, 'bundler');
  if (!VALID_BUNDLERS.includes(bundler)) {
    throw new Error(`--bundler must be one of ${VALID_BUNDLERS.join(', ')}`);
  }
  const tarballsDir = path.resolve(requireOpt(opts, 'tarballs'));
  const workDir = path.resolve(requireOpt(opts, 'work'));
  const dryRun = Boolean(opts['dry-run']);
  const variants = (opts.variants || DEFAULT_VARIANTS.join(','))
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  fs.mkdirSync(workDir, { recursive: true });
  const protos = dryRun ? {} : readCandidates(tarballsDir);
  if (dryRun) {
    for (const v of variants) {
      if (v !== 'published') {
        protos[v] = {
          id: v,
          compat: { version: '2.1.9-dry', file: path.join(tarballsDir, v, 'compat.tgz') },
          db: { version: '1.1.7-dry', file: path.join(tarballsDir, v, 'db.tgz') }
        };
      }
    }
  } else {
    for (const v of variants) {
      if (v !== 'published' && !protos[v]) {
        throw new Error(`Variant ${v} not found in ${tarballsDir}`);
      }
    }
  }

  const cert = dryRun ? null : makeCert(path.join(workDir, 'tls'));
  const probeScript = path.join(workDir, 'load-probe.cjs');
  writeProbeScript(probeScript);
  const ctx = { workDir, cert, probeScript, dryRun };

  let results;
  switch (bundler) {
    case 'esbuild':
      results = await runEsbuild(variants, protos, ctx);
      break;
    case 'webpack':
      results = await runWebpack(variants, protos, ctx);
      break;
    case 'nextjs':
      results = await runNextjs(variants, protos, ctx);
      break;
    case 'astro':
      results = await runAstro(variants, protos, ctx);
      break;
  }

  const meta = {
    bundler,
    node: process.version,
    variants,
    dryRun,
    timestamp: new Date().toISOString()
  };
  writeJson(path.join(workDir, 'results.json'), { meta, results });
  const summary = renderSummary(meta, results);
  writeText(path.join(workDir, 'summary.md'), summary);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }

  const unexpectedFailures = results.filter(
    r => !r.dryRun && r.eval && !r.eval.ok && !r.eval.expectedFailure
  );
  return unexpectedFailures.length ? 1 : 0;
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (command === 'run') {
    const code = await cmdRun(opts);
    process.exit(code);
  }
  throw new Error(`Unknown command: ${command || '(none)'}. Expected: run`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
