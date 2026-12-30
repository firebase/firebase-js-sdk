/**
 * @license
 * Copyright 2020 Google LLC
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
import { logger } from './logger';
import * as indexeddb from './indexeddb';
import * as util from '@firebase/util';
import { writeTokenToStorage, readTokenFromStorage } from './storage';

vi.mock('./indexeddb', { spy: true });
vi.mock('@firebase/util', { spy: true });

describe('Storage', () => {
  const app = getFakeApp();
  const fakeToken = {
    token: 'fake-app-check-token',
    expireTimeMillis: 345,
    issuedAtTimeMillis: 0
  };

  it('sets and gets appCheck token to indexeddb', async () => {
    await writeTokenToStorage(app, fakeToken);
    expect(await readTokenFromStorage(app)).toEqual(fakeToken);
  });

  it('saves a refreshed token after the database connection closes', async () => {
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
    await writeTokenToStorage(app, fakeToken);
    transaction.mock.results[0].value.db.close();

    const refreshed = { ...fakeToken, token: 'refreshed' };
    await writeTokenToStorage(app, refreshed);
    expect(await readTokenFromStorage(app)).toEqual(refreshed);
  });

  it('shares a reopened connection across concurrent reads', async () => {
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
    await writeTokenToStorage(app, fakeToken);
    transaction.mock.results[0].value.db.close();

    const open = vi.spyOn(indexedDB, 'open');
    const tokens = await Promise.all([
      readTokenFromStorage(app),
      readTokenFromStorage(app)
    ]);
    expect(tokens).toEqual([fakeToken, fakeToken]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['InvalidStateError', 2],
    ['NotFoundError', 1]
  ] as const)('limits transaction attempts for %s', async (name, attempts) => {
    const transaction = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(() => {
        // A DOMException from another realm doesn't share our prototype.
        throw Object.assign(new Error('Cannot start transaction'), { name });
      });
    await expect(indexeddb.readTokenFromIndexedDB(app)).rejects.toMatchObject({
      name
    });
    expect(transaction).toHaveBeenCalledTimes(attempts);
  });

  it('no op for writeTokenToStorage() if indexeddb is not available', async () => {
    vi.spyOn(util, 'isIndexedDBAvailable').mockReturnValue(false);
    await writeTokenToStorage(app, fakeToken);
    expect(await readTokenFromStorage(app)).toBe(undefined);
  });

  it('writeTokenToStorage() still resolves if writing to indexeddb failed', async () => {
    const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(indexeddb, 'writeTokenToIndexedDB').mockRejectedValue(
      'something went wrong!'
    );
    await expect(writeTokenToStorage(app, fakeToken)).resolves.not.toThrow();
    expect(warnStub.mock.calls[0][0]).toContain('something went wrong!');
  });

  it('resolves with undefined if indexeddb is not available', async () => {
    vi.spyOn(util, 'isIndexedDBAvailable').mockReturnValue(false);
    expect(await readTokenFromStorage(app)).toBe(undefined);
  });

  it('resolves with undefined if reading indexeddb failed', async () => {
    const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(indexeddb, 'readTokenFromIndexedDB').mockRejectedValue(
      'something went wrong!'
    );
    expect(await readTokenFromStorage(app)).toBe(undefined);
    expect(warnStub.mock.calls[0][0]).toContain('something went wrong!');
  });

  it('writeTokenToStorage() resolves (and warns) if the IndexedDB transaction aborts without onerror', async () => {
    const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    // Ensure DB is opened first so we spy on the real IDBDatabase.transaction.
    await readTokenFromStorage(app);

    const txSpy = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(() => {
        const fakeTx: {
          objectStore: () => { put: () => Record<string, unknown> };
          onerror: ((e: Event) => void) | null;
          onabort: ((e: Event) => void) | null;
        } = {
          objectStore: () => ({
            put: () => {
              queueMicrotask(() => {
                fakeTx.onabort?.({
                  target: { error: new Error('transaction aborted') }
                } as unknown as Event);
              });
              return {};
            }
          }),
          onerror: null,
          onabort: null
        };
        return fakeTx as unknown as IDBTransaction;
      });

    await expect(writeTokenToStorage(app, fakeToken)).resolves.toBeUndefined();
    expect(warnStub).toHaveBeenCalled();
    expect(String(warnStub.mock.calls[0][0])).toContain('transaction aborted');
    txSpy.mockRestore();
  });

  it('readTokenFromStorage() resolves undefined (and warns) if the IndexedDB transaction aborts without onerror', async () => {
    const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await readTokenFromStorage(app);

    const txSpy = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(() => {
        const fakeTx: {
          objectStore: () => { get: () => Record<string, unknown> };
          onerror: ((e: Event) => void) | null;
          onabort: ((e: Event) => void) | null;
        } = {
          objectStore: () => ({
            get: () => {
              queueMicrotask(() => {
                fakeTx.onabort?.({
                  target: { error: new Error('read aborted') }
                } as unknown as Event);
              });
              return {};
            }
          }),
          onerror: null,
          onabort: null
        };
        return fakeTx as unknown as IDBTransaction;
      });

    await expect(readTokenFromStorage(app)).resolves.toBeUndefined();
    expect(warnStub).toHaveBeenCalled();
    expect(String(warnStub.mock.calls[0][0])).toContain('read aborted');
    txSpy.mockRestore();
  });
});
