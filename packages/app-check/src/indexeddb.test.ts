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
import { getFakeApp } from '../test/util';
import { readTokenFromIndexedDB, writeTokenToIndexedDB } from './indexeddb';

// The db handle is module-level, so this lives in its own file to get a
// module that has not opened the database yet.

describe('indexeddb', () => {
  it('retries opening the database after a failed open', async () => {
    const app = getFakeApp();
    const token = {
      token: 'fake-app-check-token',
      expireTimeMillis: 345,
      issuedAtTimeMillis: 0
    };
    const openSpy = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw new Error('open failed');
    });

    await expect(readTokenFromIndexedDB(app)).rejects.toThrow();
    openSpy.mockRestore();

    await writeTokenToIndexedDB(app, token);
    expect(await readTokenFromIndexedDB(app)).toEqual(token);
  });
});
