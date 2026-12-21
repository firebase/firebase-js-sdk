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

import https from 'https';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import createBaseConfig, {
  applyProjectDefaults,
  isCoverageEnabled
} from '../../config/vitest.base.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SANDBOX_PROXY_PREFIX = '/__firestore_sandbox_proxy';
const SANDBOX_PROXY_URL_RE =
  /^\/([a-z0-9-]+\.sandbox\.googleapis\.com)(\/.*)$/i;
const STRIPPED_REQ_HEADERS = new Set([
  'host',
  'origin',
  'referer',
  'cookie',
  'connection',
  'keep-alive',
  'proxy-connection',
  'upgrade',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform'
]);
const STRIPPED_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'alt-svc'
]);

/**
 * Same-origin Vite dev server proxy for `https://*.sandbox.googleapis.com`
 * used by browser tests when `FIRESTORE_TARGET_BACKEND === 'nightly'`
 * and `FIRESTORE_ACCESS_TOKEN` is set (nightly CI).
 * Attaches the `Authorization: Bearer` header server-side in Node so browser
 * requests avoid unauthenticated cross-origin CORS preflights.
 */
function sandboxAuthProxyPlugin(accessToken) {
  return {
    name: 'firestore-sandbox-auth-proxy',
    configureServer(server) {
      const agent = new https.Agent({ keepAlive: true, maxSockets: 64 });
      server.httpServer?.once('close', () => agent.destroy());

      server.middlewares.use(SANDBOX_PROXY_PREFIX, (req, res) => {
        const match = SANDBOX_PROXY_URL_RE.exec(req.url || '');
        if (!match) {
          res.statusCode = 400;
          res.end('Invalid sandbox proxy target');
          return;
        }
        const [, targetHost, targetPath] = match;

        const headers = {};
        for (const [key, value] of Object.entries(req.headers)) {
          const lower = key.toLowerCase();
          if (value !== undefined && !STRIPPED_REQ_HEADERS.has(lower)) {
            headers[lower] = value;
          }
        }
        headers.host = targetHost;
        if (!headers.authorization) {
          headers.authorization = `Bearer ${accessToken}`;
        }

        const upstreamReq = https.request(
          {
            protocol: 'https:',
            hostname: targetHost,
            port: 443,
            method: req.method,
            path: targetPath,
            headers,
            agent
          },
          upstreamRes => {
            const responseHeaders = {};
            for (const [key, value] of Object.entries(upstreamRes.headers)) {
              const lower = key.toLowerCase();
              if (value !== undefined && !STRIPPED_RES_HEADERS.has(lower)) {
                responseHeaders[lower] = value;
              }
            }
            res.socket?.setNoDelay(true);
            res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
            res.flushHeaders();
            upstreamRes.pipe(res);
            upstreamRes.on('error', err => {
              if (!res.destroyed) {
                res.destroy(err);
              }
            });
          }
        );

        upstreamReq.setTimeout(0);
        upstreamReq.on('error', err => {
          if (!res.headersSent) {
            res.statusCode = 502;
            res.end(`Sandbox proxy error: ${err.message}`);
          } else if (!res.destroyed) {
            res.destroy(err);
          }
        });

        req.on('aborted', () => upstreamReq.destroy());
        res.on('close', () => {
          if (!res.writableEnded) {
            upstreamReq.destroy();
          }
        });

        req.pipe(upstreamReq);
      });
    }
  };
}

function stripTypeExportsPlugin() {
  // TODO: Use ts.transpileModule per file, for speed
  let program;
  const enableSourceMap = isCoverageEnabled();
  return {
    name: 'strip-type-exports',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.ts') || !code.includes('export {')) {
        return null;
      }
      if (!program) {
        const configPath = path.resolve(__dirname, 'tsconfig.json');
        const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
        const parsedConfig = ts.parseJsonConfigFileContent(
          configFile.config,
          ts.sys,
          __dirname
        );
        program = ts.createProgram(parsedConfig.fileNames, {
          ...parsedConfig.options,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ESNext,
          sourceMap: enableSourceMap,
          inlineSources: enableSourceMap,
          inlineSourceMap: false
        });
      }
      const sf = program.getSourceFile(cleanId);
      if (!sf) {
        return null;
      }
      let emittedCode = null;
      let emittedMap = null;
      program.emit(sf, (fileName, data) => {
        if (fileName.endsWith('.js')) {
          emittedCode = data;
        } else if (fileName.endsWith('.js.map')) {
          emittedMap = data;
        }
      });
      if (emittedCode !== null) {
        let map = null;
        if (emittedMap) {
          map = JSON.parse(emittedMap);
          // tsc writes `sources` relative to the outDir output path; point them
          // at the module itself so Vite and coverage resolve the right file.
          map.sources = [cleanId];
          delete map.sourceRoot;
        }
        return { code: emittedCode, map };
      }
      return null;
    }
  };
}

function platformBase64Plugin(isBrowser) {
  return {
    name: 'firestore-platform-base64',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?')[0];
      if (cleanId.endsWith('/src/platform/base64.ts')) {
        const target = isBrowser ? './browser/base64' : './node/base64';
        return {
          code: code.replace(
            /const platform = require\([^)]+\);/,
            `import * as platform from '${target}';`
          ),
          map: null
        };
      }
      if (
        cleanId.endsWith('.ts') &&
        code.includes("require('../../../../../config/project.json')")
      ) {
        return {
          code: code.replace(
            /const (\w+) = require\('\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/config\/project\.json'\);/g,
            "import $1 from '../../../../../config/project.json';"
          ),
          map: null
        };
      }
      return null;
    }
  };
}

const config = createBaseConfig(import.meta.url);
config.test.onUnhandledError = error => {
  if (
    error?.message?.includes(
      'Invalid bundle format: Reached the end of bundle when a length string is expected.'
    )
  ) {
    return false;
  }
};

const isLite = (process.env.TEST_PLATFORM || '').endsWith('_lite');
const hasTargetBackend = Boolean(
  process.env.FIRESTORE_TARGET_BACKEND || process.env.FIRESTORE_EMULATOR_PORT
);
const hasExplicitSuiteArg = process.argv.some(
  arg => arg.includes('test/integration') || arg.includes('test/lite')
);

const nightlyAccessToken =
  process.env.FIRESTORE_TARGET_BACKEND === 'nightly'
    ? process.env.FIRESTORE_ACCESS_TOKEN
    : undefined;

config.test.projects = config.test.projects.map(project => {
  const isBrowser = project.test?.name === 'browser';
  const platformDir = isLite ? `${project.test.name}_lite` : project.test.name;

  const setupFiles = [...(project.test.setupFiles || [])];
  if (!isBrowser && process.env.USE_MOCK_PERSISTENCE === 'YES') {
    setupFiles.unshift(
      path.resolve(__dirname, 'test/util/node_persistence.ts')
    );
  }
  if (isBrowser && nightlyAccessToken) {
    setupFiles.unshift(
      path.resolve(__dirname, 'test/util/browser_sandbox_auth.ts')
    );
  }

  const exclude = [...(project.test.exclude || [])];
  if (isLite) {
    exclude.push('test/unit/**', 'test/integration/**');
  } else {
    exclude.push('test/lite/**');
    if (!isBrowser) {
      exclude.push('test/integration/browser/**');
    }
    if (!hasTargetBackend && !hasExplicitSuiteArg) {
      exclude.push('test/integration/**');
    }
  }

  return {
    ...project,
    define: {
      ...(project.define || {}),
      ...(isBrowser
        ? {
            'process.env': JSON.stringify({
              FIRESTORE_TARGET_DB_ID: process.env.FIRESTORE_TARGET_DB_ID,
              RUN_ENTERPRISE_TESTS: process.env.RUN_ENTERPRISE_TESTS,
              FIRESTORE_TARGET_BACKEND: process.env.FIRESTORE_TARGET_BACKEND,
              FIRESTORE_ACCESS_TOKEN: nightlyAccessToken,
              FIRESTORE_EMULATOR_PORT: process.env.FIRESTORE_EMULATOR_PORT,
              FIRESTORE_EMULATOR_PROJECT_ID:
                process.env.FIRESTORE_EMULATOR_PROJECT_ID,
              FIRESTORE_PROJECT_ID: process.env.FIRESTORE_PROJECT_ID,
              GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
              TEST_PLATFORM: process.env.TEST_PLATFORM,
              USE_MOCK_PERSISTENCE: process.env.USE_MOCK_PERSISTENCE,
              FIRESTORE_RUN_LARGE_DOC_TESTS:
                process.env.FIRESTORE_RUN_LARGE_DOC_TESTS,
              FIRESTORE_RUN_COMPREHENSIVE_TESTS:
                process.env.FIRESTORE_RUN_COMPREHENSIVE_TESTS,
              INCLUDE_FIRESTORE_PERSISTENCE:
                process.env.INCLUDE_FIRESTORE_PERSISTENCE
            })
          }
        : {})
    },
    optimizeDeps: {
      ...(project.optimizeDeps || {}),
      include: [
        ...(project.optimizeDeps?.include || []),
        ...(isBrowser ? ['buffer', '@js-temporal/polyfill'] : [])
      ]
    },
    plugins: [
      ...(project.plugins || []),
      platformBase64Plugin(isBrowser),
      ...(isBrowser ? [stripTypeExportsPlugin()] : []),
      ...(isBrowser && nightlyAccessToken
        ? [sandboxAuthProxyPlugin(nightlyAccessToken)]
        : [])
    ],
    resolve: {
      ...project.resolve,
      alias: [
        ...(Array.isArray(project.resolve?.alias) ? project.resolve.alias : []),
        {
          find: /^(.*)\/platform\/(?!base64)([^.\/]*)(\.ts)?$/,
          replacement: `$1/platform/${platformDir}/$2.ts`
        }
      ]
    },
    test: {
      ...project.test,
      setupFiles,
      ...(isBrowser
        ? {
            browser: {
              ...project.test.browser,
              instances: [
                {
                  browser:
                    process.env.BROWSERS === 'WebkitHeadless'
                      ? 'webkit'
                      : process.env.BROWSERS === 'Firefox'
                        ? 'firefox'
                        : 'chromium'
                }
              ]
            },
            isolate: false
          }
        : {}),
      ...(isLite ? { include: ['test/lite/**/*.test.ts'] } : {}),
      exclude
    }
  };
});

applyProjectDefaults(config, {
  testTimeout: 20000,
  hookTimeout: 20000,
  retry: process.env.CI ? 3 : 0,
  fileParallelism: false,
  screenshotFailures: false
});

export default config;
