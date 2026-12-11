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

// This module only contains pure functions (no side effects, no imports) so
// that the argument selection of `run-tests.ts` can be unit tested without
// spawning Vitest.

/** The names of the Vitest projects defined in `vitest.config.mjs`. */
export type VitestProject = 'node' | 'browser';

/**
 * Returns the Vitest project that runs the tests for the given
 * `--platform` value. `browser` and `browser_lite` run in the `browser`
 * project; every other platform (`node`, `node_lite`, ...) runs in the `node`
 * project.
 */
export function getVitestProject(platform: string): VitestProject {
  return platform === 'browser' || platform === 'browser_lite'
    ? 'browser'
    : 'node';
}

export interface VitestArgsOptions {
  /** The value of the `--platform` option. */
  platform: string;
  /** Whether to run Vitest under the Node inspector (`--debug`). */
  debug?: boolean;
  /** Absolute path of `vitest.mjs`, used to run Vitest in debug mode. */
  vitestMjs: string;
  /** The value of the `--grep` option, used to filter tests by name. */
  grep?: string;
  /** Test file filters passed to Vitest. */
  files?: string[];
}

/**
 * Returns the arguments to pass to the executable that runs Vitest: `vitest`
 * itself in normal mode, or `node` in debug mode.
 */
export function getVitestArgs(options: VitestArgsOptions): string[] {
  const project = `--project=${getVitestProject(options.platform)}`;
  const args = options.debug
    ? ['--inspect-brk', options.vitestMjs, project, '--no-file-parallelism']
    : ['run', project];

  if (options.grep) {
    args.push('-t', options.grep);
  }

  return args.concat(options.files ?? []);
}
