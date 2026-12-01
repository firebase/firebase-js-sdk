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

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebase postinstall '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.copyFileSync(
    path.join(__dirname, '../../postinstall.js'),
    path.join(dir, 'postinstall.js')
  );
  const env = { ...process.env };
  for (const key of [
    'FIREBASE_WEBAPP_CONFIG',
    'X_GOOGLE_TARGET_PLATFORM',
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_DATABASE_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST'
  ]) {
    delete env[key];
  }
  return {
    file: name => path.join(dir, 'dist', name),
    run: config => {
      const result = spawnSync(process.execPath, ['postinstall.js'], {
        cwd: dir,
        env: { ...env, FIREBASE_WEBAPP_CONFIG: config || '' },
        encoding: 'utf8'
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, '');
    }
  };
}

for (const config of ['', JSON.stringify({ projectId: 'demo-storage' })]) {
  test(`preserves unchanged output for ${config || 'no config'}`, t => {
    const f = fixture(t);
    f.run(config);
    for (const name of ['postinstall.js', 'postinstall.mjs']) {
      fs.utimesSync(f.file(name), 1000, 1000);
    }
    f.run(config);
    for (const name of ['postinstall.js', 'postinstall.mjs']) {
      assert.equal(fs.statSync(f.file(name)).mtimeMs, 1000000);
    }
  });
}

test('updates config, clears stale config and recreates missing files', t => {
  const f = fixture(t);
  f.run();
  const defaults = fs.readFileSync(f.file('postinstall.js'), 'utf8');
  f.run(JSON.stringify({ projectId: 'demo-first' }));
  assert.match(fs.readFileSync(f.file('postinstall.js'), 'utf8'), /demo-first/);
  f.run(JSON.stringify({ projectId: 'demo-second' }));
  assert.match(
    fs.readFileSync(f.file('postinstall.mjs'), 'utf8'),
    /demo-second/
  );
  f.run();
  assert.equal(fs.readFileSync(f.file('postinstall.js'), 'utf8'), defaults);
  fs.unlinkSync(f.file('postinstall.js'));
  f.run();
  assert.equal(fs.readFileSync(f.file('postinstall.js'), 'utf8'), defaults);
});
