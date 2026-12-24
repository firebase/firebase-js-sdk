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

import { FetchProvider } from '../util/fetch_provider';
import { testAuth, testUser, TestAuth } from '../../../test/helpers/mock_auth';
import { UserImpl } from '../user/user_impl';
import { _getInstance } from '../util/instantiator';
import { PersistenceInternal, PersistenceType, PersistenceValue } from './';
import { inMemoryPersistence } from './in_memory';
import { KeyName, PersistenceUserManager } from './persistence_user_manager';

function makePersistence(
  type = PersistenceType.NONE,
  shouldAllowMigration = false
): {
  persistence: PersistenceInternal;
  stub: any;
} {
  const persistence: any = {
    type,
    _isAvailable: vi.fn().mockResolvedValue(true),
    _set: vi.fn().mockResolvedValue(undefined),
    _get: vi.fn().mockResolvedValue(null),
    _remove: vi.fn().mockResolvedValue(undefined),
    _addListener: vi.fn(),
    _removeListener: vi.fn(),
    _shouldAllowMigration: shouldAllowMigration
  };

  return { persistence, stub: persistence };
}

describe('core/persistence/persistence_user_manager', () => {
  let auth: TestAuth;

  beforeEach(async () => {
    auth = await testAuth();
  });

  describe('.create', () => {
    it('defaults to inMemory if no list provided', async () => {
      const manager = await PersistenceUserManager.create(auth, []);
      expect(manager.persistence).toBe(_getInstance(inMemoryPersistence));
    });

    it('handles _isAvailable throwing an error and falls back to inMemory', async () => {
      const { persistence, stub } = makePersistence();
      stub._isAvailable.mockRejectedValue(new Error('IndexedDB blocked'));
      const manager = await PersistenceUserManager.create(auth, [persistence]);
      expect(manager.persistence).toBe(_getInstance(inMemoryPersistence));
    });

    it('does not throw in constructor if _addListener throws', async () => {
      const { persistence, stub } = makePersistence();
      stub._addListener.mockImplementation(() => {
        throw new Error('addListener not supported');
      });
      stub._isAvailable.mockResolvedValue(true);
      const manager = await PersistenceUserManager.create(auth, [persistence]);
      expect(manager.persistence).toBe(persistence);
    });

    it('swallows rejections from auth._onStorageEvent in storage event listener', async () => {
      const { persistence, stub } = makePersistence();
      stub._isAvailable.mockResolvedValue(true);
      const onStorageEventSpy = vi
        .spyOn(auth, '_onStorageEvent')
        .mockRejectedValueOnce(new Error('DB_TIMEOUT'));

      const manager = await PersistenceUserManager.create(auth, [persistence]);
      const listener = stub._addListener.mock.calls[0][1];
      listener(null);
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(onStorageEventSpy).toHaveBeenCalledTimes(1);
      manager.delete();
      expect(stub._removeListener).toHaveBeenCalledWith(
        'firebase:authUser:test-api-key:test-app',
        listener
      );
    });

    it('chooses the first one with a user', async () => {
      const a = makePersistence();
      const b = makePersistence();
      const c = makePersistence();
      const search = [a.persistence, b.persistence, c.persistence];
      const auth = await testAuth();
      a.stub._isAvailable.mockResolvedValue(false);
      a.stub._get.mockResolvedValueOnce(testUser(auth, 'uid').toJSON());
      b.stub._isAvailable.mockResolvedValue(true);
      b.stub._get.mockResolvedValueOnce(testUser(auth, 'uid-b').toJSON());

      const out = await PersistenceUserManager.create(auth, search);
      expect(a.stub._isAvailable).toHaveBeenCalledTimes(1);
      expect(b.stub._isAvailable).toHaveBeenCalledTimes(1);
      expect(c.stub._isAvailable).toHaveBeenCalledTimes(1);

      // a should not be chosen since it is not available (despite having a user).
      expect(out.persistence).toBe(a.persistence);
    });

    it('defaults to first available persistence if no user', async () => {
      const a = makePersistence();
      const b = makePersistence();
      const c = makePersistence();
      const search = [a.persistence, b.persistence, c.persistence];
      const auth = await testAuth();
      a.stub._isAvailable.mockResolvedValue(false);
      b.stub._isAvailable.mockResolvedValue(true);
      c.stub._isAvailable.mockResolvedValue(true);

      const out = await PersistenceUserManager.create(auth, search);
      expect(a.stub._isAvailable).toHaveBeenCalledTimes(1);
      expect(b.stub._isAvailable).toHaveBeenCalledTimes(1);
      expect(c.stub._isAvailable).toHaveBeenCalledTimes(1);

      // a should not be chosen since it is not available (despite having a user).
      expect(out.persistence).toBe(b.persistence);
    });

    it('searches in order for a user', async () => {
      const a = makePersistence();
      const b = makePersistence();
      const c = makePersistence();
      const search = [a.persistence, b.persistence, c.persistence];
      const auth = await testAuth();
      const user = testUser(auth, 'uid');
      a.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(testUser(auth, 'wrong-uid').toJSON());

      const out = await PersistenceUserManager.create(auth, search);
      expect(a.stub._get).toHaveBeenCalledTimes(1);
      expect(b.stub._get).not.toHaveBeenCalled();
      expect(c.stub._get).not.toHaveBeenCalled();

      expect(out.persistence).toBe(a.persistence);
      expect((await out.getCurrentUser())!.uid).toBe(user.uid);
    });

    it('migrate found user to higher order persistence, if applicable', async () => {
      const a = makePersistence(PersistenceType.NONE, true);
      const b = makePersistence(PersistenceType.NONE, true);
      const c = makePersistence(PersistenceType.NONE, true);
      const search = [a.persistence, b.persistence, c.persistence];
      const auth = await testAuth();
      const user = testUser(auth, 'uid');
      a.stub._isAvailable.mockResolvedValue(true);
      b.stub._isAvailable.mockResolvedValue(true);
      c.stub._isAvailable.mockResolvedValue(true);
      b.stub._get.mockResolvedValue(user.toJSON());
      c.stub._get.mockResolvedValue(testUser(auth, 'wrong-uid').toJSON());

      let persistedUserInA: PersistenceValue | null = null;
      a.stub._set.mockImplementation(
        async (_: string, value: PersistenceValue) => {
          persistedUserInA = value;
        }
      );
      a.stub._get.mockImplementation(async () => persistedUserInA);

      const out = await PersistenceUserManager.create(auth, search);
      expect(a.stub._set).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app',
        user.toJSON()
      );
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(c.stub._set).not.toHaveBeenCalled();
      expect(b.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
      expect(c.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );

      expect(out.persistence).toBe(a.persistence);
      expect((await out.getCurrentUser())!.uid).toBe(user.uid);
    });

    it('migrate found user to available persistence, if applicable', async () => {
      const a = makePersistence(PersistenceType.NONE, true);
      const b = makePersistence(PersistenceType.NONE, true);
      const c = makePersistence(PersistenceType.NONE, true);
      const search = [a.persistence, b.persistence, c.persistence];
      const auth = await testAuth();
      const user = testUser(auth, 'uid');
      a.stub._isAvailable.mockResolvedValue(false); // Important
      b.stub._isAvailable.mockResolvedValue(true);
      c.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      c.stub._get.mockResolvedValue(testUser(auth, 'wrong-uid').toJSON());

      let persistedUserInB: PersistenceValue | null = null;
      b.stub._set.mockImplementation(
        async (_: string, value: PersistenceValue) => {
          persistedUserInB = value;
        }
      );
      b.stub._get.mockImplementation(async () => persistedUserInB);

      const out = await PersistenceUserManager.create(auth, search);
      expect(b.stub._set).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app',
        user.toJSON()
      );
      expect(a.stub._set).not.toHaveBeenCalled();
      expect(c.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
      expect(c.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );

      expect(out.persistence).toBe(b.persistence);
      expect((await out.getCurrentUser())!.uid).toBe(user.uid);
    });

    it('keeps primary persistence with existing user and skips migration when _probeAvailability timed out (#10691)', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const search = [a.persistence, b.persistence];
      const auth = await testAuth();
      const user = testUser(auth, 'uid');
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(null);

      const out = await PersistenceUserManager.create(auth, search);
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).not.toHaveBeenCalled();
      // Readable secondary stores are still purged to clean up any pre-existing stale duplicates
      expect(b.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
      expect(out.persistence).toBe(a.persistence);
      expect((await out.getCurrentUser())?.uid).toBe('uid');
    });

    it('purges pre-existing stale copy in readable secondary store when primary times out with existing user (#10691 upgrade)', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'uid-stale');
      a.stub._isAvailable.mockResolvedValue(false);
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(user.toJSON());

      const out = await PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      expect(out.persistence).toBe(a.persistence);
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).not.toHaveBeenCalled();
      expect(b.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
    });

    it('purges readable non-migratable secondary store when primary times out with an existing user and migrationHierarchy is empty', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.SESSION, false);
      const user = testUser(auth, 'uid-no-migration-target');
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(user.toJSON());

      const out = await PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      expect(out.persistence).toBe(a.persistence);
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).not.toHaveBeenCalled();
      expect(b.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
    });

    it('migrates existing user when _probeAvailability reports permanent non-timeout unavailability', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'uid-perm');
      a.stub._isAvailable.mockResolvedValue(false);
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: false });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(null);

      const out = await PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      expect(a.stub._probeAvailability).toHaveBeenCalledTimes(1);
      expect(a.stub._isAvailable).not.toHaveBeenCalled();
      expect(out.persistence).toBe(b.persistence);
      expect(b.stub._set).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app',
        user.toJSON()
      );
      expect(a.stub._remove).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app'
      );
    });

    it('falls back to secondary persistence and skips _remove on primary when primary has no user and _probeAvailability timed out', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const search = [a.persistence, b.persistence];
      const auth = await testAuth();
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(null);
      b.stub._get.mockResolvedValue(null);

      const out = await PersistenceUserManager.create(auth, search);
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).not.toHaveBeenCalled();
      expect(out.persistence).toBe(b.persistence);
    });

    it('falls back to secondary user and skips _remove on primary when primary has no user and _probeAvailability timed out', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'secondary-uid');
      a.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(null);
      b.stub._get.mockResolvedValue(user.toJSON());

      const out = await PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      expect(out.persistence).toBe(b.persistence);
      expect((await out.getCurrentUser())?.uid).toBe('secondary-uid');
      expect(a.stub._remove).not.toHaveBeenCalled();
    });

    it('uses per-call _probeAvailability result across concurrent startups without shared mutable state', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'uid-concurrent');
      a.stub._get.mockResolvedValue(user.toJSON());
      a.stub._isAvailable.mockResolvedValue(false);
      let resolveFirst!: (val: {
        available: boolean;
        timedOut: boolean;
      }) => void;
      const firstProbe = new Promise<{ available: boolean; timedOut: boolean }>(
        res => {
          resolveFirst = res;
        }
      );
      a.stub._probeAvailability = vi
        .fn()
        .mockReturnValueOnce(firstProbe)
        .mockResolvedValueOnce({ available: true, timedOut: false });
      b.stub._isAvailable.mockResolvedValue(true);

      const firstCreate = PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      const secondCreate = PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      const secondOut = await secondCreate;
      resolveFirst({ available: false, timedOut: true });
      const firstOut = await firstCreate;

      expect(a.stub._probeAvailability).toHaveBeenCalledTimes(2);
      expect(a.stub._isAvailable).not.toHaveBeenCalled();
      expect(firstOut.persistence).toBe(a.persistence);
      expect(secondOut.persistence).toBe(a.persistence);
      expect(b.stub._set).not.toHaveBeenCalled();
      expect(a.stub._remove).not.toHaveBeenCalled();
    });

    it('uses default user key if none provided', async () => {
      const { stub, persistence } = makePersistence();
      stub._isAvailable.mockResolvedValue(true);
      await PersistenceUserManager.create(auth, [persistence]);
      expect(stub._get).toHaveBeenCalledWith(
        'firebase:authUser:test-api-key:test-app'
      );
    });

    it('uses user key if provided', async () => {
      const { stub, persistence } = makePersistence();
      stub._isAvailable.mockResolvedValue(true);
      await PersistenceUserManager.create(
        auth,
        [persistence],
        KeyName.REDIRECT_USER
      );
      expect(stub._get).toHaveBeenCalledWith(
        'firebase:redirectUser:test-api-key:test-app'
      );
    });

    it('returns in-memory persistence if all else fails', async () => {
      const a = makePersistence();
      const b = makePersistence();
      const c = makePersistence();
      const search = [a.persistence, b.persistence, c.persistence];
      a.stub._isAvailable.mockResolvedValue(false);
      b.stub._isAvailable.mockResolvedValue(false);
      c.stub._isAvailable.mockResolvedValue(false);

      const out = await PersistenceUserManager.create(auth, search);
      expect(out.persistence).toBe(_getInstance(inMemoryPersistence));
      expect(a.stub._get).toHaveBeenCalledTimes(1);
      expect(b.stub._get).toHaveBeenCalledTimes(1);
      expect(c.stub._get).toHaveBeenCalledTimes(1);
    });

    it('falls back to next available persistence, loads user, and skips _remove on primary when primary _get throws', async () => {
      const brokenPrimary = makePersistence(PersistenceType.LOCAL, true);
      const fallbackSecondary = makePersistence(PersistenceType.LOCAL, true);
      const thirdPersistence = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'fallback-uid');

      brokenPrimary.stub._isAvailable.mockRejectedValue(
        new Error('IndexedDB open failed')
      );
      brokenPrimary.stub._get.mockRejectedValue(
        new Error('IndexedDB read failed')
      );
      brokenPrimary.stub._remove.mockRejectedValue(
        new Error('IndexedDB remove failed')
      );

      fallbackSecondary.stub._isAvailable.mockResolvedValue(true);
      fallbackSecondary.stub._get.mockResolvedValue(user.toJSON());
      thirdPersistence.stub._isAvailable.mockResolvedValue(true);

      const out = await PersistenceUserManager.create(auth, [
        brokenPrimary.persistence,
        fallbackSecondary.persistence,
        thirdPersistence.persistence
      ]);

      expect(out.persistence).toBe(fallbackSecondary.persistence);
      expect((await out.getCurrentUser())?.uid).toBe('fallback-uid');
      // Never delete from a persistence store whose _get threw
      expect(brokenPrimary.stub._remove).not.toHaveBeenCalled();
      expect(thirdPersistence.stub._remove).toHaveBeenCalledTimes(1);
    });

    it('skips _remove on persistence whose _get threw even when _isAvailable succeeded and no user is found anywhere', async () => {
      const brokenPrimary = makePersistence(PersistenceType.LOCAL, true);
      const fallbackSecondary = makePersistence(PersistenceType.LOCAL, true);
      const thirdPersistence = makePersistence(PersistenceType.LOCAL, true);

      brokenPrimary.stub._isAvailable.mockResolvedValue(true);
      brokenPrimary.stub._get.mockRejectedValue(new Error('DB_TIMEOUT'));

      fallbackSecondary.stub._isAvailable.mockResolvedValue(true);
      fallbackSecondary.stub._get.mockResolvedValue(null);
      thirdPersistence.stub._isAvailable.mockResolvedValue(true);
      thirdPersistence.stub._get.mockResolvedValue(null);

      const out = await PersistenceUserManager.create(auth, [
        fallbackSecondary.persistence,
        brokenPrimary.persistence,
        thirdPersistence.persistence
      ]);

      expect(out.persistence).toBe(fallbackSecondary.persistence);
      expect(await out.getCurrentUser()).toBeNull();
      // Never delete from a store we couldn't read, while still cleaning readable non-selected stores
      expect(brokenPrimary.stub._remove).not.toHaveBeenCalled();
      expect(thirdPersistence.stub._remove).toHaveBeenCalledTimes(1);
    });

    it('uses a user in another store without waiting for a timed-out initial read', async () => {
      const primary = makePersistence(PersistenceType.LOCAL, true);
      const fallback = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'fallback-uid');
      primary.stub._get.mockRejectedValue(new Error('DB_TIMEOUT'));
      primary.stub._getForInitialization = vi.fn();
      primary.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      fallback.stub._get.mockResolvedValue(user.toJSON());

      const manager = await PersistenceUserManager.create(auth, [
        primary.persistence,
        fallback.persistence
      ]);

      expect(manager.persistence).toBe(fallback.persistence);
      expect((await manager.getCurrentUser())?.uid).toBe('fallback-uid');
      expect(primary.stub._getForInitialization).not.toHaveBeenCalled();
      expect(primary.stub._remove).not.toHaveBeenCalled();
      manager.delete();
    });

    it('allows a signed-out state after a timed-out initial read confirms there is no user', async () => {
      const primary = makePersistence(PersistenceType.LOCAL, true);
      const fallback = makePersistence(PersistenceType.LOCAL, true);
      primary.stub._get.mockRejectedValueOnce(new Error('DB_TIMEOUT'));
      primary.stub._getForInitialization = vi.fn().mockResolvedValue(null);

      const manager = await PersistenceUserManager.create(auth, [
        primary.persistence,
        fallback.persistence
      ]);

      expect(primary.stub._getForInitialization).toHaveBeenCalledWith(
        'firebase:authUser:test-api-key:test-app'
      );
      expect(await manager.getCurrentUser()).toBeNull();
      manager.delete();
    });

    it('keeps persistence with user when _shouldAllowMigration is true but no other migration target is available', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'existing-local-uid');

      // Simulate #10540 with single [indexedDBLocalPersistence] where readwrite (_isAvailable)
      // fails due to a suspended background tab, while readonly (_get) still succeeds.
      a.stub._isAvailable.mockResolvedValue(false);
      a.stub._get.mockResolvedValue(user.toJSON());

      const out = await PersistenceUserManager.create(auth, [a.persistence]);
      // Should keep `a.persistence` rather than polluting the shared inMemoryPersistence singleton
      expect(out.persistence).toBe(a.persistence);
      expect((await out.getCurrentUser())?.uid).toBe('existing-local-uid');
    });

    it('reads user via _get before probing _isAvailable so a readwrite probe cannot block readonly user discovery (#10540)', async () => {
      const a = makePersistence(PersistenceType.LOCAL, true);
      const b = makePersistence(PersistenceType.LOCAL, true);
      const user = testUser(auth, 'pre-probe-uid');

      // Simulate real browser IndexedDB FIFO lock manager: once `_isAvailable()` queues a
      // `readwrite` transaction behind a frozen tab's `readonly` transaction, subsequent
      // `readonly` (`_get`) transactions on that store also block/fail.
      let writeProbeQueued = false;
      a.stub._isAvailable.mockImplementation(async () => {
        writeProbeQueued = true;
        return false;
      });
      a.stub._get.mockImplementation(async () => {
        if (writeProbeQueued) {
          throw new Error('DB_TIMEOUT');
        }
        return user.toJSON();
      });
      b.stub._isAvailable.mockResolvedValue(true);

      let migratedUser: PersistenceValue | null = null;
      b.stub._set.mockImplementation(
        async (_: string, val: PersistenceValue) => {
          migratedUser = val;
        }
      );
      b.stub._get.mockImplementation(async () => migratedUser);

      const out = await PersistenceUserManager.create(auth, [
        a.persistence,
        b.persistence
      ]);
      expect(out.persistence).toBe(b.persistence);
      expect((await out.getCurrentUser())?.uid).toBe('pre-probe-uid');
    });
  });

  describe('manager methods', () => {
    let persistenceStub: ReturnType<typeof makePersistence>['stub'];
    let manager: PersistenceUserManager;

    beforeEach(async () => {
      const { persistence, stub } = makePersistence(PersistenceType.SESSION);
      stub._isAvailable.mockResolvedValue(true);
      persistenceStub = stub;
      manager = await PersistenceUserManager.create(auth, [persistence]);
    });

    it('#setCurrentUser calls underlying persistence w/ key', async () => {
      const user = testUser(auth, 'uid');
      await manager.setCurrentUser(user);
      expect(persistenceStub._set).toHaveBeenCalledWith(
        'firebase:authUser:test-api-key:test-app',
        user.toJSON()
      );
    });

    it('#removeCurrentUser calls underlying persistence', async () => {
      await manager.removeCurrentUser();
      expect(persistenceStub._remove).toHaveBeenCalledWith(
        'firebase:authUser:test-api-key:test-app'
      );
    });

    it('#getCurrentUser calls with instantiator', async () => {
      const rawObject = {};
      const userImplStub = vi
        .spyOn(UserImpl, '_fromJSON')
        .mockReturnValue(null as any);
      persistenceStub._get.mockReturnValue(Promise.resolve(rawObject));

      await manager.getCurrentUser();
      expect(userImplStub).toHaveBeenCalledWith(auth, rawObject);

      userImplStub.mockRestore();
    });

    it('#savePersistenceForRedirect calls through', async () => {
      await manager.savePersistenceForRedirect();
      expect(persistenceStub._set).toHaveBeenCalledWith(
        'firebase:persistence:test-api-key:test-app',
        'SESSION'
      );
    });

    describe('#setPersistence', () => {
      it('returns immediately if persistence is not changed', async () => {
        const spy = vi.spyOn(manager, 'getCurrentUser');
        await manager.setPersistence(manager.persistence);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
      });

      it('removes current user & sets it in the new persistence', async () => {
        const { persistence: nextPersistence, stub: nextStub } =
          makePersistence();
        const auth = await testAuth();
        const user = testUser(auth, 'uid');
        persistenceStub._get.mockReturnValue(Promise.resolve(user.toJSON()));

        await manager.setPersistence(nextPersistence);
        expect(persistenceStub._get).toHaveBeenCalled();
        expect(persistenceStub._remove).toHaveBeenCalled();
        expect(nextStub._set).toHaveBeenCalledWith(
          'firebase:authUser:test-api-key:test-app',
          user.toJSON()
        );
      });

      it('migrates user for a different persistence even if .type matches', async () => {
        const { persistence, stub } = makePersistence(PersistenceType.LOCAL);
        await manager.setPersistence(persistence);
        const auth = await testAuth();
        const user = testUser(auth, 'uid');
        stub._get.mockReturnValue(Promise.resolve(user.toJSON()));

        const { persistence: nextPersistence, stub: nextStub } =
          makePersistence(PersistenceType.LOCAL);

        // This should migrate the user even if both has type LOCAL. For example, developer may want
        // to switch from localStorage to indexedDB (both type LOCAL) and we should honor that.
        await manager.setPersistence(nextPersistence);
        expect(stub._get).toHaveBeenCalled();
        expect(stub._remove).toHaveBeenCalled();
        expect(nextStub._set).toHaveBeenCalledWith(
          'firebase:authUser:test-api-key:test-app',
          user.toJSON()
        );
      });
    });

    it('#_consumeInitialUser returns user once when availability probe timed out, and null otherwise', async () => {
      const timedOut = makePersistence(PersistenceType.LOCAL);
      const user = testUser(auth, 'initial-uid');
      timedOut.stub._isAvailable.mockResolvedValue(false);
      timedOut.stub._probeAvailability = vi
        .fn()
        .mockResolvedValue({ available: false, timedOut: true });
      timedOut.stub._get.mockResolvedValue(user.toJSON());

      const createdTimedOut = await PersistenceUserManager.create(auth, [
        timedOut.persistence
      ]);
      expect(timedOut.stub._get).toHaveBeenCalledTimes(1);
      expect(createdTimedOut._consumeInitialUser()?.uid).toBe('initial-uid');
      expect(timedOut.stub._get).toHaveBeenCalledTimes(1);
      expect(createdTimedOut._consumeInitialUser()).toBeNull();

      const healthy = makePersistence(PersistenceType.LOCAL);
      healthy.stub._isAvailable.mockResolvedValue(true);
      healthy.stub._get.mockResolvedValue(user.toJSON());
      const createdHealthy = await PersistenceUserManager.create(auth, [
        healthy.persistence
      ]);
      expect(createdHealthy._consumeInitialUser()).toBeNull();
    });

    it('#setCurrentUserIfSameUid delegates to _setIf and parses existingValue on mismatch', async () => {
      const { persistence, stub } = makePersistence(PersistenceType.LOCAL);
      const userA = testUser(auth, 'uid-a');
      const userB = testUser(auth, 'uid-b');
      stub._setIf = vi.fn(
        async (
          _key: string,
          _value: PersistenceValue,
          condition: (existing: PersistenceValue | null) => boolean
        ) => {
          expect(condition(userA.toJSON())).toBe(true);
          expect(condition(userB.toJSON())).toBe(false);
          expect(condition(null)).toBe(false);
          return { persisted: false, existingValue: userB.toJSON() };
        }
      );

      const created = await PersistenceUserManager.create(auth, [persistence]);
      const result = await created.setCurrentUserIfSameUid(userA);

      expect(stub._setIf).toHaveBeenCalledTimes(1);
      expect(result.persisted).toBe(false);
      expect(result.storedUser?.uid).toBe('uid-b');
    });

    it('#setCurrentUserIfSameUid treats non-object existingValue as null without calling fetch', async () => {
      const { persistence, stub } = makePersistence(PersistenceType.LOCAL);
      const userA = testUser(auth, 'uid-a');
      const fetchSpy = vi.spyOn(FetchProvider, 'fetch');
      try {
        stub._setIf = vi.fn().mockResolvedValue({
          persisted: false,
          existingValue: 'unexpected-raw-string'
        });

        const created = await PersistenceUserManager.create(auth, [
          persistence
        ]);
        const result = await created.setCurrentUserIfSameUid(userA);

        expect(result).toEqual({ persisted: false, storedUser: null });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
