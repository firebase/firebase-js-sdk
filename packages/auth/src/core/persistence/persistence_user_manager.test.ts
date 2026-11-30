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

    it('skips _remove on persistence whose _isAvailable timed out', async () => {
      const a = makePersistence(PersistenceType.NONE, true);
      const b = makePersistence(PersistenceType.NONE, true);
      const search = [a.persistence, b.persistence];
      const auth = await testAuth();
      const user = testUser(auth, 'uid');
      a.stub._isAvailable.mockImplementation(async () => {
        (a.persistence as { _lastProbeTimedOut?: boolean })._lastProbeTimedOut =
          true;
        return false;
      });
      b.stub._isAvailable.mockResolvedValue(true);
      a.stub._get.mockResolvedValue(user.toJSON());
      b.stub._get.mockResolvedValue(null);

      const out = await PersistenceUserManager.create(auth, search);
      expect(b.stub._set).toHaveBeenCalledExactlyOnceWith(
        'firebase:authUser:test-api-key:test-app',
        user.toJSON()
      );
      expect(a.stub._remove).not.toHaveBeenCalled();
      expect(out.persistence).toBe(b.persistence);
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

    describe('fallback persistence synchronization (#10691)', () => {
      const userKey = 'firebase:authUser:test-api-key:test-app';
      const fallbackSyncKey =
        'firebase:authUserFallbackSync:test-api-key:test-app';

      function makeBackedPersistence(
        type = PersistenceType.LOCAL,
        shouldAllowMigration = true
      ): {
        persistence: PersistenceInternal;
        stub: any;
        store: Map<string, PersistenceValue>;
      } {
        const store = new Map<string, PersistenceValue>();
        const persistence: any = {
          type,
          _shouldAllowMigration: shouldAllowMigration,
          _isAvailable: vi.fn().mockResolvedValue(true),
          _get: vi.fn(async (key: string) => store.get(key) ?? null),
          _set: vi.fn(async (key: string, val: PersistenceValue) => {
            store.set(key, val);
          }),
          _remove: vi.fn(async (key: string) => {
            store.delete(key);
          }),
          _addListener: vi.fn(),
          _removeListener: vi.fn()
        };
        return { persistence, stub: persistence, store };
      }

      it('clears higher-priority store immediately on removeCurrentUser when it becomes writable again', async () => {
        const primary = makeBackedPersistence();
        const fallback = makeBackedPersistence();
        const user = testUser(auth, 'uid-10691');
        primary.store.set(userKey, user.toJSON());

        primary.stub._isAvailable.mockImplementationOnce(async () => {
          primary.persistence._lastProbeTimedOut = true;
          return false;
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);
        expect(primary.store.has(userKey)).toBe(true);

        // Primary unblocks before sign-out
        await manager.removeCurrentUser();
        expect(fallback.store.size).toBe(0);
        expect(primary.store.size).toBe(0);

        // Next load finds no user anywhere
        const reloaded = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(reloaded.persistence).toBe(primary.persistence);
        expect(await reloaded.getCurrentUser()).toBeNull();
      });

      it('persists fallback sign-out marker when higher-priority store remains blocked across sign-out and reloads', async () => {
        const primary = makeBackedPersistence();
        const fallback = makeBackedPersistence();
        const user = testUser(auth, 'uid-10691');
        primary.store.set(userKey, user.toJSON());

        let primaryBlocked = true;
        primary.stub._isAvailable.mockImplementation(async () => {
          primary.persistence._lastProbeTimedOut = primaryBlocked;
          return !primaryBlocked;
        });
        primary.stub._remove.mockImplementation(async (key: string) => {
          if (primaryBlocked) {
            throw new Error('DB_TIMEOUT');
          }
          primary.store.delete(key);
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);

        // Sign out while primary is still blocked
        await manager.removeCurrentUser();
        expect(fallback.store.has(userKey)).toBe(false);
        expect(fallback.store.get(fallbackSyncKey)).toEqual({
          fallbackAuthoritative: true
        });
        expect(primary.store.has(userKey)).toBe(true);

        // Reload 1 while primary is STILL blocked: stays signed out and retains marker
        const midReload = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(midReload.persistence).toBe(fallback.persistence);
        expect(await midReload.getCurrentUser()).toBeNull();
        expect(fallback.store.get(fallbackSyncKey)).toEqual({
          fallbackAuthoritative: true
        });

        // Reload 2 after primary unblocks: wipes stale primary user and cleans marker
        primaryBlocked = false;
        const finalReload = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(finalReload.persistence).toBe(primary.persistence);
        expect(await finalReload.getCurrentUser()).toBeNull();
        expect(primary.store.size).toBe(0);
        expect(fallback.store.size).toBe(0);
      });

      it('migrates newly signed-in user over stale higher-priority user on next load', async () => {
        const primary = makeBackedPersistence();
        const fallback = makeBackedPersistence();
        const userA = testUser(auth, 'uid-a');
        const userB = testUser(auth, 'uid-b');
        primary.store.set(userKey, userA.toJSON());

        let primaryBlocked = true;
        primary.stub._isAvailable.mockImplementation(async () => {
          primary.persistence._lastProbeTimedOut = primaryBlocked;
          return !primaryBlocked;
        });
        primary.stub._remove.mockImplementation(async (key: string) => {
          if (primaryBlocked) {
            throw new Error('DB_TIMEOUT');
          }
          primary.store.delete(key);
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);

        // Switch accounts while primary is still blocked
        await manager.setCurrentUser(userB);
        expect(fallback.store.get(fallbackSyncKey)).toEqual({
          fallbackAuthoritative: true
        });
        expect((primary.store.get(userKey) as any)?.uid).toBe('uid-a');

        // Reload once primary unblocks: userB replaces stale userA in primary
        primaryBlocked = false;
        const reloaded = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(reloaded.persistence).toBe(primary.persistence);
        expect((await reloaded.getCurrentUser())?.uid).toBe('uid-b');
        expect((primary.store.get(userKey) as any)?.uid).toBe('uid-b');
        expect(fallback.store.size).toBe(0);
      });

      it('does not wipe unreadable primary on passive startup removeCurrentUser when no user was loaded', async () => {
        const primary = makeBackedPersistence();
        const fallback = makeBackedPersistence();
        const userA = testUser(auth, 'uid-preserved');
        primary.store.set(userKey, userA.toJSON());

        // Simulate transient total timeout on primary during startup
        primary.stub._get.mockRejectedValueOnce(new Error('DB_TIMEOUT'));
        primary.stub._isAvailable.mockImplementationOnce(async () => {
          primary.persistence._lastProbeTimedOut = true;
          return false;
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);
        expect(await manager.getCurrentUser()).toBeNull();

        // AuthImpl.initializeCurrentUser passes skipFallbackSync when no user was loaded
        await manager.removeCurrentUser({ skipFallbackSync: true });
        expect(fallback.store.has(fallbackSyncKey)).toBe(false);
        expect(primary.store.has(userKey)).toBe(true);

        // Next load recovers userA from primary
        const reloaded = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect((await reloaded.getCurrentUser())?.uid).toBe('uid-preserved');
      });

      it('does not wipe higher-priority persistence on cross-tab storage events (skipFallbackSync)', async () => {
        const primary = makeBackedPersistence();
        const fallback = makeBackedPersistence();
        const userA = testUser(auth, 'uid-cross-tab');
        primary.store.set(userKey, userA.toJSON());

        primary.stub._isAvailable.mockImplementationOnce(async () => {
          primary.persistence._lastProbeTimedOut = true;
          return false;
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);

        // Simulate another healthy tab cleaning fallback localStorage and firing a storage event
        fallback.store.delete(userKey);
        await manager.removeCurrentUser({ skipFallbackSync: true });
        expect(primary.store.has(userKey)).toBe(true);
        expect(fallback.store.has(fallbackSyncKey)).toBe(false);
      });

      it('preserves session user on reload after fallback followed by setPersistence(session)', async () => {
        const primary = makeBackedPersistence(PersistenceType.LOCAL, true);
        const fallback = makeBackedPersistence(PersistenceType.LOCAL, true);
        const session = makeBackedPersistence(PersistenceType.SESSION, false);
        const userA = testUser(auth, 'uid-a');
        primary.store.set(userKey, userA.toJSON());

        let primaryBlocked = true;
        primary.stub._isAvailable.mockImplementation(async () => {
          primary.persistence._lastProbeTimedOut = primaryBlocked;
          return !primaryBlocked;
        });
        primary.stub._remove.mockImplementation(async (key: string) => {
          if (primaryBlocked) {
            throw new Error('DB_TIMEOUT');
          }
          primary.store.delete(key);
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence,
          session.persistence
        ]);
        expect(manager.persistence).toBe(fallback.persistence);

        await manager.setPersistence(session.persistence);
        expect(manager.persistence).toBe(session.persistence);
        expect((await manager.getCurrentUser())?.uid).toBe('uid-a');

        primaryBlocked = false;
        const reloaded = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence,
          session.persistence
        ]);
        expect((await reloaded.getCurrentUser())?.uid).toBe('uid-a');
      });

      it('clears fallback marker when switching back to primary while signed out and then signing in', async () => {
        const primary = makeBackedPersistence(PersistenceType.LOCAL, true);
        const fallback = makeBackedPersistence(PersistenceType.LOCAL, true);
        const userA = testUser(auth, 'uid-a');
        const userB = testUser(auth, 'uid-b');
        primary.store.set(userKey, userA.toJSON());

        let primaryBlocked = true;
        primary.stub._isAvailable.mockImplementation(async () => {
          primary.persistence._lastProbeTimedOut = primaryBlocked;
          return !primaryBlocked;
        });
        primary.stub._remove.mockImplementation(async (key: string) => {
          if (primaryBlocked) {
            throw new Error('DB_TIMEOUT');
          }
          primary.store.delete(key);
        });

        const manager = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        await manager.removeCurrentUser();
        await manager.setPersistence(primary.persistence);

        primaryBlocked = false;
        await manager.setCurrentUser(userB);
        expect(fallback.store.has(fallbackSyncKey)).toBe(false);

        const reloaded = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence
        ]);
        expect((await reloaded.getCurrentUser())?.uid).toBe('uid-b');
      });

      it('does not wipe another tab on primary when signed-out fallback tab calls setPersistence', async () => {
        const primary = makeBackedPersistence(PersistenceType.LOCAL, true);
        const fallback = makeBackedPersistence(PersistenceType.LOCAL, true);
        const session = makeBackedPersistence(PersistenceType.SESSION, false);
        const userA = testUser(auth, 'uid-a');
        const userB = testUser(auth, 'uid-b');
        primary.store.set(userKey, userA.toJSON());

        let primaryBlocked = true;
        primary.stub._isAvailable.mockImplementation(async () => {
          primary.persistence._lastProbeTimedOut = primaryBlocked;
          return !primaryBlocked;
        });
        primary.stub._remove.mockImplementation(async (key: string) => {
          if (primaryBlocked) {
            throw new Error('DB_TIMEOUT');
          }
          primary.store.delete(key);
        });

        const tab1 = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence,
          session.persistence
        ]);
        await tab1.removeCurrentUser();

        primaryBlocked = false;
        const tab2 = await PersistenceUserManager.create(auth, [
          primary.persistence,
          fallback.persistence,
          session.persistence
        ]);
        await tab2.setCurrentUser(userB);
        expect(fallback.store.has(fallbackSyncKey)).toBe(false);

        await tab1.setPersistence(session.persistence);
        expect((primary.store.get(userKey) as any)?.uid).toBe('uid-b');
      });
    });
  });
});
