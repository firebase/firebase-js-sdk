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
    // Use a separate build tsconfig rather than tsconfigOverride because
    // rollup-plugin-typescript2 deep-merges tsconfigOverride with lodash.merge,
    // which cannot clear the `paths` entry in tsconfig.json (needed only for
    // `tsc --noEmit` on test files).
    tsconfig: 'tsconfig.build.json'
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
   * Standalone Build (used by Admin SDK).
   * @firebase/database and only @firebase/database is bundled in this build.
   */
  {
    input: 'src/index.standalone.ts',
    output: [
      {
        file: standalonePkg.main.replace('../', ''),
        format: 'cjs',
        esModule: true,
        sourcemap: true
      }
    ],
    plugins: [
      ...buildPlugins,
      resolveModule({
        exportConditions: ['standalone'],
        preferBuiltins: true
      }),
      commonjs()
    ],
    treeshake: {
      moduleSideEffects: false
    },
    external: id =>
      // For the standalone bundle, exclude peerDependencies from externals,
      // so app and app-compat will be bundled.
      depsOnly
        .filter(dep => dep !== '@firebase/database')
        .some(dep => id === dep || id.startsWith(`${dep}/`)),
    onwarn: onWarn
  }
];

export default [...esmBuilds, ...cjsBuilds];
