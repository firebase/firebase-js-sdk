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

const { execSync } = require('child_process');
const fs = require('fs');

const BROWSER_EXECUTABLES = {
  chromium: ['chromium', 'chromium-headless-shell'],
  firefox: ['firefox'],
  webkit: ['webkit']
};

function getRequiredExecutables() {
  if (!process.env.BROWSERS) {
    return BROWSER_EXECUTABLES.chromium;
  }
  const browsers = process.env.BROWSERS.split(',')
    .map(b => b.trim())
    .filter(Boolean);
  if (browsers.length === 0) {
    return BROWSER_EXECUTABLES.chromium;
  }
  const unsupported = browsers.filter(
    b => !Object.hasOwn(BROWSER_EXECUTABLES, b)
  );
  if (unsupported.length > 0) {
    throw new Error(
      `Unsupported BROWSERS value(s): ${unsupported.join(', ')}. ` +
        `Supported values are: ${Object.keys(BROWSER_EXECUTABLES).join(', ')}.`
    );
  }
  const executables = new Set();
  for (const browser of browsers) {
    for (const exec of BROWSER_EXECUTABLES[browser]) {
      executables.add(exec);
    }
  }
  return [...executables];
}

function areExecutablesInstalled(executables) {
  try {
    const coreBundle = require(
      require.resolve('playwright-core/lib/coreBundle', {
        paths: [process.cwd(), __dirname]
      })
    );
    const { registry } = coreBundle.registry;
    return executables.every(name =>
      fs.existsSync(registry.findExecutable(name).executablePath())
    );
  } catch {
    return false;
  }
}

function isChromiumInstalled() {
  return areExecutablesInstalled(['chromium', 'chromium-headless-shell']);
}

function ensurePlaywright() {
  const executables = getRequiredExecutables();
  if (!areExecutablesInstalled(executables)) {
    const browserList = executables.join(' ');
    console.log(
      `[ensure_playwright] Playwright browser binaries (${browserList}) not found. Installing...`
    );
    try {
      execSync(`npx playwright install ${browserList}`, {
        stdio: 'inherit'
      });
    } catch (err) {
      console.error(
        `[ensure_playwright] Failed to install Playwright browsers (${browserList}):`,
        err
      );
      process.exit(1);
    }
  }
}

// Ensure binary exists on execution
ensurePlaywright();

module.exports = {
  isChromiumInstalled,
  ensurePlaywright
};
