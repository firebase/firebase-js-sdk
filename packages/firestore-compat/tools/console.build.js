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

/**
 * Firebase console uses firestore in its special way.
 * This file creates a build target for it.
 */
const rollup = require('rollup');
const terser = require('@rollup/plugin-terser');
const { nodeResolve } = require('@rollup/plugin-node-resolve');
const typescriptPlugin = require('rollup-plugin-typescript2');
const typescript = require('typescript');
const json = require('@rollup/plugin-json');
const fs = require('fs');
const util = require('util');
const fs_writeFile = util.promisify(fs.writeFile);
const rollupUtil = require('../../firestore/rollup.shared');

const EXPORTNAME = '__firestore_exports__';
const OUTPUT_FOLDER = 'dist';
const OUTPUT_FILE = 'standalone.js';

const es6InputOptions = {
  input: 'src/index.console.ts',
  plugins: [
    nodeResolve(),
    typescriptPlugin({
      typescript,
      tsconfigOverride: {
        compilerOptions: {
          target: 'es6'
        }
      },
      transformers: [rollupUtil.removeAssertTransformer]
    }),
    json({ preferConst: true }),
    terser({
      format: {
        ascii_only: true, // escape unicode chars
        comments: false
      }
    })
  ]
};

const es6OutputOptions = {
  file: `${OUTPUT_FOLDER}/${OUTPUT_FILE}`,
  name: EXPORTNAME,
  format: 'iife'
};

const POSTFIX = `window['${EXPORTNAME}']=${EXPORTNAME};`;

async function build() {
  const es6Bundle = await rollup.rollup(es6InputOptions);
  const {
    output: [{ code }]
  } = await es6Bundle.generate(es6OutputOptions);

  const output = `${String(code)}${POSTFIX}`;

  if (!fs.existsSync(OUTPUT_FOLDER)) {
    fs.mkdirSync(OUTPUT_FOLDER);
  }

  await fs_writeFile(es6OutputOptions.file, output, 'utf-8');
}

build();
