/**
 * @license
 * Copyright 2022 Google LLC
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

import glob from 'glob';
import { existsSync } from 'fs';
import { resolve, parse } from 'path';
import { projectRoot as root } from '../utils';

/**
 * Top level fields in package.json that may point to entry point and
 * typings files.
 */
const TOP_LEVEL_FIELDS = [
  'main',
  'browser',
  'module',
  'typings',
  'react-native',
  'cordova',
  'webworker',
  'main-esm'
];

/**
 * Valid condition keys inside `package.json` `exports` objects.
 * Prevents typos (such as `"types:"`) that Node and TypeScript silently ignore.
 */
const VALID_EXPORT_CONDITIONS = new Set([
  // Standard Node.js / TypeScript / bundler conditions
  'types',
  'node',
  'node-addons',
  'import',
  'require',
  'module',
  'browser',
  'development',
  'production',
  'default',
  // Platform and Firebase-specific conditions used in this repo
  'react-native',
  'cordova',
  'web-extension',
  'webworker',
  'lite',
  'standalone'
]);

interface Result {
  packageName: string;
  found: boolean;
  filePath: string;
  fieldPath: string;
}
const results: Result[] = [];
const invalidExportConditions: string[] = [];

/**
 * Get paths to packages. Only check the ones we actually
 * publish (packages/*).
 */
function getPkgJsonPaths(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    glob('packages/**/package.json', (err, paths) => {
      if (err) reject(err);
      resolve(paths);
    });
  });
}

/**
 * Recursively check `exports` field in package.json.
 */
function checkExports(
  pkgName: string,
  pkgRoot: string,
  path: string = '',
  exports: Record<string, any>
) {
  for (const key in exports) {
    const isTopLevelSubpath = path === '' && key.startsWith('.');
    if (!isTopLevelSubpath && !VALID_EXPORT_CONDITIONS.has(key)) {
      invalidExportConditions.push(
        `${pkgName}: Invalid exports condition key "${key}" at "exports${path}[${key}]".`
      );
    }

    const value = exports[key];
    if (typeof value === 'string') {
      const filePath = resolve(pkgRoot, value);
      const result = {
        packageName: pkgName,
        found: false,
        filePath,
        fieldPath: `exports${path}[${key}]`
      };
      if (existsSync(filePath)) {
        result.found = true;
      }
      results.push(result);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      checkExports(
        pkgName,
        pkgRoot,
        path ? `${path}[${key}]` : `[${key}]`,
        value
      );
    }
  }
}

/**
 * Check the paths in the `typesVersions` field in package.json. Paths with a
 * `*` wildcard are skipped; no package in this repo uses them today.
 */
function checkTypesVersions(
  pkgName: string,
  pkgRoot: string,
  typesVersions: Record<string, Record<string, string[]>>
) {
  for (const range in typesVersions) {
    for (const pattern in typesVersions[range]) {
      for (const path of typesVersions[range][pattern]) {
        if (path.includes('*')) {
          continue;
        }
        const filePath = resolve(pkgRoot, path);
        results.push({
          packageName: pkgName,
          found: existsSync(filePath),
          filePath,
          fieldPath: `typesVersions[${range}][${pattern}]`
        });
      }
    }
  }
}

async function main() {
  const paths = await getPkgJsonPaths();

  for (const path of paths) {
    const { dir } = parse(path);
    if (dir.includes('node_modules') || dir.includes('/demo')) {
      continue;
    }
    const pkgRoot = resolve(root, dir);
    if (existsSync(`${pkgRoot}/package.json`)) {
      const pkg = require(`${pkgRoot}/package.json`);
      if (!pkg.name) {
        // Probably dummy package.json with 'type: module'
        continue;
      }
      console.log(`Checking ${dir}/package.json`);

      /**
       * Check top level fields.
       */
      for (const field of TOP_LEVEL_FIELDS) {
        if (pkg[field]) {
          const filePath = resolve(pkgRoot, pkg[field]);
          const result = {
            packageName: pkg.name,
            found: false,
            filePath,
            fieldPath: field
          };
          if (existsSync(filePath)) {
            result.found = true;
          }
          results.push(result);
        }
      }
      /**
       * Check all levels of exports field.
       */
      if (pkg.exports && typeof pkg.exports === 'object') {
        checkExports(pkg.name, pkgRoot, '', pkg.exports);
      }
      /**
       * Check typesVersions field.
       */
      if (pkg.typesVersions) {
        checkTypesVersions(pkg.name, pkgRoot, pkg.typesVersions);
      }
    }
  }

  let hasErrors: boolean = false;

  for (const result of results) {
    if (!result.found) {
      hasErrors = true;
      console.log(
        `${result.packageName}: Field "${result.fieldPath}" ` +
          `points to ${result.filePath} which is not found.`
      );
    }
  }

  for (const error of invalidExportConditions) {
    hasErrors = true;
    console.log(error);
  }

  /**
   * Fail CI if any missing paths or invalid export conditions found.
   */
  if (hasErrors) {
    process.exit(1);
  }
}

main();
