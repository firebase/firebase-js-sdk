/**
 * @license
 * Copyright 2021 Google LLC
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

import json from '@rollup/plugin-json';
import typescriptPlugin from 'rollup-plugin-typescript2';
import typescript from 'typescript';
import commonjs from '@rollup/plugin-commonjs';
import resolveModule from '@rollup/plugin-node-resolve';

import pkg from './package.json' with { type: 'json' };
import standalonePkg from './standalone/package.json' with { type: 'json' };
import tsconfig from './tsconfig.json' with { type: 'json' };
import { emitModulePackageFile } from '../../scripts/build/rollup_emit_module_package_file.js';

const depsAndPeerDeps = Object.keys({
  ...pkg.peerDependencies,
  ...pkg.dependencies
});
const depsOnly = Object.keys(pkg.dependencies);

function onWarn(warning, defaultWarn) {
  if (warning.code === 'CIRCULAR_DEPENDENCY') {
    throw new Error(warning);
  }
  defaultWarn(warning);
}

const buildPlugins = [
  typescriptPlugin({
    typescript,
    abortOnError: false,
    tsconfigOverride: {
      compilerOptions: {
        rootDir: '..'
      },
      exclude: [...(tsconfig.exclude || []), 'test/**', '**/*.test.ts']
    }
  }),
  json({ preferConst: true })
];

const esmBuilds = [
  /**
   * Node.js Build
   */
  {
    input: 'src/index.node.ts',
    output: [
      {
        file: pkg.exports['.'].node.import,
        format: 'es',
        sourcemap: true
      }
    ],
    plugins: [...buildPlugins, emitModulePackageFile()],
    treeshake: {
      moduleSideEffects: false
    },
    external: id =>
      depsAndPeerDeps.some(dep => id === dep || id.startsWith(`${dep}/`)),
    onwarn: onWarn
  },
  /**
   * Browser Build
   */
  {
    input: 'src/index.ts',
    output: [
      {
        file: pkg.browser,
        format: 'es',
        sourcemap: true
      }
    ],
    plugins: buildPlugins,
    treeshake: {
      moduleSideEffects: false
    },
    external: id =>
      depsAndPeerDeps.some(dep => id === dep || id.startsWith(`${dep}/`)),
    onwarn: onWarn
  }
];

// PROTOTYPE (install-matrix experiment): which admin entry to build.
// - "unbundled" (default, option F): require @firebase/database's app-free
//   Node entry (@firebase/database/standalone) at runtime.
// - "external-deps" (option C-ext): inline @firebase/database as #10799 does,
//   but keep faye-websocket (and everything it loads) external, so admin runs
//   the copy that's installed and that lockfiles and scanners see. The pack
//   step adds faye-websocket to this package's dependencies for that variant.
const standaloneVariant = process.env.RTDB_STANDALONE_VARIANT || 'unbundled';
if (!['unbundled', 'external-deps'].includes(standaloneVariant)) {
  throw new Error(`Unknown RTDB_STANDALONE_VARIANT ${standaloneVariant}`);
}

const standaloneUnbundled = {
  output: { paths: { '@firebase/database': '@firebase/database/standalone' } },
  plugins: buildPlugins,
  external: id => depsOnly.some(dep => id === dep || id.startsWith(`${dep}/`))
};

const standaloneExternalDeps = {
  output: {},
  plugins: [
    ...buildPlugins,
    resolveModule({
      exportConditions: ['standalone'],
      preferBuiltins: true
    }),
    commonjs()
  ],
  external: id =>
    [
      ...depsOnly.filter(dep => dep !== '@firebase/database'),
      'faye-websocket'
    ].some(dep => id === dep || id.startsWith(`${dep}/`))
};

const standaloneConfig =
  standaloneVariant === 'external-deps'
    ? standaloneExternalDeps
    : standaloneUnbundled;

const cjsBuilds = [
  /**
   * Node.js Build
   */
  {
    input: 'src/index.node.ts',
    output: [
      {
        file: pkg.main,
        format: 'cjs',
        esModule: true,
        sourcemap: true
      }
    ],
    plugins: buildPlugins,
    treeshake: {
      moduleSideEffects: false
    },
    external: id =>
      depsAndPeerDeps.some(dep => id === dep || id.startsWith(`${dep}/`)),
    onwarn: onWarn
  },
  /**
   * Standalone Build (used by Admin SDK). See standaloneVariant above.
   */
  {
    input: 'src/index.standalone.ts',
    output: [
      {
        file: standalonePkg.main.replace('../', ''),
        format: 'cjs',
        esModule: true,
        sourcemap: true,
        ...standaloneConfig.output
      }
    ],
    plugins: standaloneConfig.plugins,
    treeshake: {
      moduleSideEffects: false
    },
    external: standaloneConfig.external,
    onwarn: onWarn
  }
];

export default [...esmBuilds, ...cjsBuilds];
