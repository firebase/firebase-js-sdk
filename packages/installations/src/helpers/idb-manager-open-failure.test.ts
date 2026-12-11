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
import { AppConfig } from '../interfaces/installation-impl';
import {
  InstallationEntry,
  RequestStatus
} from '../interfaces/installation-entry';
import { getFakeAppConfig } from '../testing/fake-generators';
import '../testing/setup';
import { get, set } from './idb-manager';

const VALUE: InstallationEntry = {
  fid: 'VALUE',
  registrationStatus: RequestStatus.NOT_STARTED
};

// The db handle is module-level, so this lives in its own file to get a
// module that has not opened the database yet.
describe('idb manager open failure', () => {
  it('retries opening the database after a failed open', async () => {
    const appConfig: AppConfig = getFakeAppConfig();
    // A database newer than the one the SDK expects makes the open fail
    // asynchronously with a VersionError.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('firebase-installations-database', 2);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    await expect(get(appConfig)).rejects.toThrow();

    // Remove the newer database; the next call must be able to open again.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(
        'firebase-installations-database'
      );
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });

    await set(appConfig, VALUE);
    expect(await get(appConfig)).toEqual(VALUE);
  });
});
