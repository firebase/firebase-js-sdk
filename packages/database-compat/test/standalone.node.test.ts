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

import * as fs from 'fs';
import * as http from 'http';
import Module, { createRequire } from 'module';
import { AddressInfo } from 'net';
import * as path from 'path';
import * as vm from 'vm';

const COMPAT_PKG_DIR = path.resolve(__dirname, '..');
const COMPAT_BUNDLE_PATH = path.join(
  COMPAT_PKG_DIR,
  'dist/index.standalone.js'
);
const COMPAT_SRC_DIR = path.join(COMPAT_PKG_DIR, 'src');
const COMPAT_PKG = JSON.parse(
  fs.readFileSync(path.join(COMPAT_PKG_DIR, 'package.json'), 'utf8')
) as { dependencies: Record<string, string> };
const COMPAT_DECLARED_DEPS = Object.keys(COMPAT_PKG.dependencies);

const DB_PKG_DIR = path.resolve(__dirname, '../../database');
const DB_BUNDLE_PATH = path.join(DB_PKG_DIR, 'dist/index.standalone.js');
const DB_SRC_DIR = path.join(DB_PKG_DIR, 'src');
const DB_PKG = JSON.parse(
  fs.readFileSync(path.join(DB_PKG_DIR, 'package.json'), 'utf8')
) as { dependencies: Record<string, string> };
const DB_DECLARED_DEPS = Object.keys(DB_PKG.dependencies);

function matchesDeclaredDep(id: string, deps: string[]): boolean {
  return deps.some(dep => id === dep || id.startsWith(`${dep}/`));
}

/**
 * Allows Node built-ins and @firebase/database-compat's declared dependencies
 * (never peerDependencies), permitting @firebase/database only via /standalone.
 */
function isAllowedCompatExternal(id: string): boolean {
  if (Module.isBuiltin(id)) {
    return true;
  }
  if (id === '@firebase/database' || id.startsWith('@firebase/database/')) {
    return id === '@firebase/database/standalone';
  }
  return matchesDeclaredDep(id, COMPAT_DECLARED_DEPS);
}

/**
 * Allows Node built-ins and @firebase/database's declared dependencies only
 * (never peerDependencies such as @firebase/app).
 */
function isAllowedDatabaseExternal(id: string): boolean {
  return Module.isBuiltin(id) || matchesDeclaredDep(id, DB_DECLARED_DEPS);
}

function runCjsInSandbox(
  filePath: string,
  scopedRequire: (id: string) => unknown
): Record<string, any> {
  const code = fs.readFileSync(filePath, 'utf8');
  const wrapper = vm.runInThisContext(Module.wrap(code), {
    filename: filePath
  }) as (
    exports: Record<string, any>,
    require: (id: string) => unknown,
    module: { exports: Record<string, any> },
    filename: string,
    dirname: string
  ) => void;

  const mod: { exports: Record<string, any> } = { exports: {} };
  wrapper(mod.exports, scopedRequire, mod, filePath, path.dirname(filePath));
  return mod.exports;
}

function extractStaticRequires(filePath: string): string[] {
  const code = fs.readFileSync(filePath, 'utf8');
  return [
    ...new Set(
      [...code.matchAll(/\brequire\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    )
  ];
}

function findOutOfPackageSourcemapSources(
  bundlePath: string,
  allowedSrcDir: string
): { totalSources: number; unexpectedSources: string[] } {
  const mapPath = `${bundlePath}.map`;
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8')) as {
    sources: string[];
  };
  const bundleDir = path.dirname(bundlePath);
  const unexpectedSources = map.sources.filter(source => {
    const abs = path.resolve(bundleDir, source);
    const rel = path.relative(allowedSrcDir, abs);
    return (
      rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
    );
  });
  return { totalSources: map.sources.length, unexpectedSources };
}

/**
 * Loads the built CJS standalone entries for @firebase/database-compat and
 * @firebase/database in fresh module wrappers, allowing only Node built-ins
 * and each package's declared dependencies (never peerDependencies) so
 * undeclared or @firebase/app requires fail even under hoisted node_modules.
 */
function loadStandaloneBundle(): {
  exports: Record<string, any>;
  compatRequires: string[];
  databaseRequires: string[];
} {
  const compatNativeRequire = createRequire(COMPAT_BUNDLE_PATH);
  const compatRequires: string[] = [];
  const databaseRequires: string[] = [];

  const loadDatabaseStandalone = (
    resolvedPath: string
  ): Record<string, any> => {
    const dbNativeRequire = createRequire(resolvedPath);
    const dbScopedRequire = (id: string): unknown => {
      databaseRequires.push(id);
      if (!isAllowedDatabaseExternal(id)) {
        throw new Error(
          `@firebase/database/standalone must only require declared dependencies, not "${id}"`
        );
      }
      return dbNativeRequire(id);
    };
    return runCjsInSandbox(resolvedPath, dbScopedRequire);
  };

  const compatScopedRequire = (id: string): unknown => {
    compatRequires.push(id);
    if (!isAllowedCompatExternal(id)) {
      throw new Error(
        `@firebase/database-compat/standalone must only require declared dependencies (and @firebase/database only via /standalone), not "${id}"`
      );
    }
    if (id === '@firebase/database/standalone') {
      const resolved = compatNativeRequire.resolve(id);
      expect(fs.realpathSync(resolved)).toBe(fs.realpathSync(DB_BUNDLE_PATH));
      return loadDatabaseStandalone(resolved);
    }
    return compatNativeRequire(id);
  };

  const exports = runCjsInSandbox(COMPAT_BUNDLE_PATH, compatScopedRequire);
  return { exports, compatRequires, databaseRequires };
}

describe('Standalone entry (Admin SDK)', () => {
  it('requires @firebase/database/standalone and only declared dependencies (never @firebase/app)', () => {
    const {
      exports: standalone,
      compatRequires,
      databaseRequires
    } = loadStandaloneBundle();

    expect(typeof standalone.initStandalone).toBe('function');
    expect(typeof standalone.enableLogging).toBe('function');
    expect(standalone.ServerValue).toBeDefined();
    expect(compatRequires).toContain('@firebase/database/standalone');
    expect(databaseRequires).toContain('faye-websocket');
    expect(databaseRequires).not.toContain('@firebase/app');

    // Also inspect all static require() calls so lazy requires outside
    // module initialization cannot slip past the runtime check.
    const badCompatRequires = extractStaticRequires(COMPAT_BUNDLE_PATH).filter(
      id => !isAllowedCompatExternal(id)
    );
    expect(badCompatRequires).toEqual([]);

    const badDatabaseRequires = extractStaticRequires(DB_BUNDLE_PATH).filter(
      id => !isAllowedDatabaseExternal(id)
    );
    expect(badDatabaseRequires).toEqual([]);
  });

  it('does not inline @firebase/database or third-party packages into either standalone build', () => {
    const compatMap = findOutOfPackageSourcemapSources(
      COMPAT_BUNDLE_PATH,
      COMPAT_SRC_DIR
    );
    expect(compatMap.totalSources).toBeGreaterThan(0);
    expect(compatMap.unexpectedSources).toEqual([]);

    const dbMap = findOutOfPackageSourcemapSources(DB_BUNDLE_PATH, DB_SRC_DIR);
    expect(dbMap.totalSources).toBeGreaterThan(0);
    expect(dbMap.unexpectedSources).toEqual([]);
  });

  it('sends Admin Authorization and User-Agent headers on WebSocket upgrade', async () => {
    const originalEmulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
    const utilCjs = createRequire(COMPAT_BUNDLE_PATH)('@firebase/util') as {
      CONSTANTS: { NODE_ADMIN?: boolean };
    };
    const originalNodeAdmin = utilCjs.CONSTANTS.NODE_ADMIN;
    const server = http.createServer();
    let instance: any;
    let ref: any;
    const listener = () => {};

    try {
      delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;

      let resolveUpgrade!: (headers: http.IncomingHttpHeaders) => void;
      let rejectUpgrade!: (err: Error) => void;
      const upgradeHeadersPromise = new Promise<http.IncomingHttpHeaders>(
        (resolve, reject) => {
          resolveUpgrade = resolve;
          rejectUpgrade = reject;
        }
      );

      server.on('upgrade', (req, socket) => {
        resolveUpgrade(req.headers);
        socket.destroy();
      });

      server.on('request', (req, res) => {
        res.destroy();
        rejectUpgrade(
          new Error(
            `Expected WebSocket upgrade, but received HTTP ${req.method} ${req.url}`
          )
        );
      });

      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', onError);
          resolve();
        });
      });

      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}?ns=standalone-test`;
      const { exports: standalone } = loadStandaloneBundle();
      const mockApp = {
        name: 'standalone-test-app',
        options: { databaseURL: url },
        INTERNAL: {
          // Matches firebase-admin's app.INTERNAL (no getUid()). Not called
          // for http:// URLs when nodeAdmin is true; RTDB uses
          // EmulatorTokenProvider('owner'), which sends "Bearer owner".
          getToken: async () => null,
          addAuthTokenListener: () => {},
          removeAuthTokenListener: () => {}
        }
      };

      ({ instance } = standalone.initStandalone(
        mockApp,
        url,
        'admin-test-ver',
        true
      ));
      ref = instance.ref('test');
      ref.on('value', listener);

      const headers = await upgradeHeadersPromise;
      expect(headers['authorization']).toBe('Bearer owner');
      expect(headers['user-agent']).toMatch(
        /^Firebase\/\d+\/admin-test-ver\/.+\/AdminNode$/
      );
    } finally {
      if (ref) {
        ref.off('value', listener);
      }
      if (instance) {
        instance.goOffline();
        await instance.INTERNAL.delete();
      }
      if (server.listening) {
        await new Promise<void>(resolve => {
          server.close(() => resolve());
        });
      }
      if (originalEmulatorHost === undefined) {
        delete process.env.FIREBASE_DATABASE_EMULATOR_HOST;
      } else {
        process.env.FIREBASE_DATABASE_EMULATOR_HOST = originalEmulatorHost;
      }
      if (originalNodeAdmin === undefined) {
        delete utilCjs.CONSTANTS.NODE_ADMIN;
      } else {
        utilCjs.CONSTANTS.NODE_ADMIN = originalNodeAdmin;
      }
    }
  });
});
