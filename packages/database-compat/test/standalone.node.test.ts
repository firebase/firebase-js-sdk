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

const BUNDLE_PATH = path.resolve(__dirname, '../dist/index.standalone.js');

const ALLOWED_EXTERNAL_DEPS = [
  '@firebase/component',
  '@firebase/logger',
  '@firebase/util',
  'tslib'
];

function isAllowedExternal(id: string): boolean {
  return (
    Module.isBuiltin(id) ||
    ALLOWED_EXTERNAL_DEPS.some(dep => id === dep || id.startsWith(`${dep}/`))
  );
}

/**
 * Loads the built CJS standalone bundle in a fresh module wrapper, allowing
 * only Node built-ins and @firebase/database-compat's own non-database
 * dependencies so accidentally unbundled peer or transitive dependencies fail
 * even under hoisted node_modules.
 */
function loadStandaloneBundle(): Record<string, any> {
  const code = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const nativeRequire = createRequire(BUNDLE_PATH);

  const scopedRequire = (id: string): unknown => {
    if (!isAllowedExternal(id)) {
      throw new Error(
        `Standalone bundle must bundle "${id}" instead of requiring it externally`
      );
    }
    return nativeRequire(id);
  };

  const wrapper = vm.runInThisContext(Module.wrap(code), {
    filename: BUNDLE_PATH
  }) as (
    exports: Record<string, any>,
    require: (id: string) => unknown,
    module: { exports: Record<string, any> },
    filename: string,
    dirname: string
  ) => void;

  const mod: { exports: Record<string, any> } = { exports: {} };
  wrapper(
    mod.exports,
    scopedRequire,
    mod,
    BUNDLE_PATH,
    path.dirname(BUNDLE_PATH)
  );
  return mod.exports;
}

describe('Standalone bundle (Admin SDK)', () => {
  it('bundles @firebase/database and peer dependencies without external requires', () => {
    const standalone = loadStandaloneBundle();
    expect(typeof standalone.initStandalone).toBe('function');
  });

  it('sends Admin Authorization and User-Agent headers on WebSocket upgrade', async () => {
    const originalEmulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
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
      const standalone = loadStandaloneBundle();
      const mockApp = {
        name: 'standalone-test-app',
        options: { databaseURL: url },
        INTERNAL: {
          // Not called for http:// URLs when nodeAdmin is true; RTDB uses
          // EmulatorTokenProvider('owner'), which sends "Bearer owner".
          getToken: async () => null,
          addAuthTokenListener: () => {},
          removeAuthTokenListener: () => {},
          getUid: () => null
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
    }
  });
});
