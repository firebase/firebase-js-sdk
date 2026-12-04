/**
 * @license
 * Copyright 2019 Google LLC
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

import { getAccountInfo } from '../../api/account_management/account';
import { ApiKey, AppName, AuthInternal } from '../../model/auth';
import { UserInternal } from '../../model/user';
import { PersistedBlob, PersistenceInternal } from '../persistence';
import { UserImpl } from '../user/user_impl';
import { _getInstance } from '../util/instantiator';
import { inMemoryPersistence } from './in_memory';

export const enum KeyName {
  AUTH_USER = 'authUser',
  AUTH_EVENT = 'authEvent',
  REDIRECT_USER = 'redirectUser',
  PERSISTENCE_USER = 'persistence'
}
export const enum Namespace {
  PERSISTENCE = 'firebase'
}

export function _persistenceKeyName(
  key: string,
  apiKey: ApiKey,
  appName: AppName
): string {
  return `${Namespace.PERSISTENCE}:${key}:${apiKey}:${appName}`;
}

export class PersistenceUserManager {
  private readonly fullUserKey: string;
  private readonly fullPersistenceKey: string;
  private readonly boundEventHandler: () => void;
  private hasInitialUser: boolean;
  private initialUser: UserInternal | null | undefined;

  private constructor(
    public persistence: PersistenceInternal,
    private readonly auth: AuthInternal,
    private readonly userKey: string,
    initialUser?: { hasValue: boolean; user: UserInternal | null }
  ) {
    const { config, name } = this.auth;
    this.fullUserKey = _persistenceKeyName(this.userKey, config.apiKey, name);
    this.fullPersistenceKey = _persistenceKeyName(
      KeyName.PERSISTENCE_USER,
      config.apiKey,
      name
    );
    this.hasInitialUser = initialUser?.hasValue ?? false;
    this.initialUser = initialUser?.user;
    this.boundEventHandler = () => {
      Promise.resolve(auth._onStorageEvent()).catch(() => {
        // Best effort; prevent unhandled rejections from background storage sync.
      });
    };
    try {
      this.persistence._addListener(this.fullUserKey, this.boundEventHandler);
    } catch {
      // Best effort; ignore errors if addListener throws
    }
  }

  private clearInitialUser(): void {
    this.hasInitialUser = false;
    this.initialUser = undefined;
  }

  _consumeInitialUser(): { hasValue: boolean; user: UserInternal | null } {
    if (!this.hasInitialUser) {
      return { hasValue: false, user: null };
    }
    const user = this.initialUser ?? null;
    this.clearInitialUser();
    return { hasValue: true, user };
  }

  setCurrentUser(user: UserInternal): Promise<void> {
    this.clearInitialUser();
    return this.persistence._set(this.fullUserKey, user.toJSON());
  }

  async setCurrentUserIfSameUid(
    user: UserInternal
  ): Promise<{ persisted: boolean; storedUser?: UserInternal | null }> {
    this.clearInitialUser();
    if (!this.persistence._setIf) {
      await this.persistence._set(this.fullUserKey, user.toJSON());
      return { persisted: true };
    }
    const result = await this.persistence._setIf(
      this.fullUserKey,
      user.toJSON(),
      existing =>
        typeof existing === 'object' &&
        existing !== null &&
        existing.uid === user.uid
    );
    if (result.persisted) {
      return { persisted: true };
    }
    const existingValue = result.existingValue ?? null;
    if (!existingValue) {
      return { persisted: false, storedUser: null };
    }
    if (typeof existingValue === 'string') {
      const response = await getAccountInfo(this.auth, {
        idToken: existingValue
      }).catch(() => undefined);
      if (!response) {
        return { persisted: false, storedUser: null };
      }
      return {
        persisted: false,
        storedUser: await UserImpl._fromGetAccountInfoResponse(
          this.auth,
          response,
          existingValue
        )
      };
    }
    try {
      return {
        persisted: false,
        storedUser: UserImpl._fromJSON(this.auth, existingValue)
      };
    } catch {
      return { persisted: false, storedUser: null };
    }
  }

  async getCurrentUser(): Promise<UserInternal | null> {
    this.clearInitialUser();
    const blob = await this.persistence._get<PersistedBlob | string>(
      this.fullUserKey
    );
    if (!blob) {
      return null;
    }
    if (typeof blob === 'string') {
      const response = await getAccountInfo(this.auth, { idToken: blob }).catch(
        () => undefined
      );
      if (!response) {
        return null;
      }
      return UserImpl._fromGetAccountInfoResponse(this.auth, response, blob);
    }
    return UserImpl._fromJSON(this.auth, blob);
  }

  removeCurrentUser(): Promise<void> {
    this.clearInitialUser();
    return this.persistence._remove(this.fullUserKey);
  }

  savePersistenceForRedirect(): Promise<void> {
    return this.persistence._set(
      this.fullPersistenceKey,
      this.persistence.type
    );
  }

  async setPersistence(newPersistence: PersistenceInternal): Promise<void> {
    if (this.persistence === newPersistence) {
      return;
    }

    this.clearInitialUser();
    const currentUser = await this.getCurrentUser();
    await this.removeCurrentUser();

    this.persistence = newPersistence;

    if (currentUser) {
      return this.setCurrentUser(currentUser);
    }
  }

  delete(): void {
    this.clearInitialUser();
    try {
      this.persistence._removeListener(
        this.fullUserKey,
        this.boundEventHandler
      );
    } catch {}
  }

  static async create(
    auth: AuthInternal,
    persistenceHierarchy: PersistenceInternal[],
    userKey = KeyName.AUTH_USER
  ): Promise<PersistenceUserManager> {
    if (!persistenceHierarchy.length) {
      return new PersistenceUserManager(
        _getInstance(inMemoryPersistence),
        auth,
        userKey
      );
    }

    const key = _persistenceKeyName(userKey, auth.config.apiKey, auth.name);

    // Search for an existing user across all persistences before running `_isAvailable()`.
    // `_get` only opens a `readonly` transaction in IndexedDB, whereas `_isAvailable()` opens
    // a `readwrite` transaction; if another tab is suspended holding a `readonly` transaction
    // (#10540), queuing a `readwrite` transaction first blocks subsequent `readonly` transactions
    // in the browser's IndexedDB lock manager.
    let foundUser: UserInternal | null = null;
    let foundPersistence: PersistenceInternal | null = null;
    const unreadablePersistences = new Set<PersistenceInternal>();
    const emptyPersistences = new Set<PersistenceInternal>();
    for (const persistence of persistenceHierarchy) {
      let blob: PersistedBlob | string | null = null;
      try {
        blob = await persistence._get<PersistedBlob | string>(key);
      } catch {
        unreadablePersistences.add(persistence);
        continue;
      }
      if (!blob) {
        emptyPersistences.add(persistence);
        continue;
      }
      try {
        let user: UserInternal;
        if (typeof blob === 'string') {
          const response = await getAccountInfo(auth, {
            idToken: blob
          }).catch(() => undefined);
          if (!response) {
            break;
          }
          user = await UserImpl._fromGetAccountInfoResponse(
            auth,
            response,
            blob
          );
        } else {
          user = UserImpl._fromJSON(auth, blob); // throws for unparsable blob (wrong format)
        }
        foundUser = user;
        foundPersistence = persistence;
        break;
      } catch {}
    }

    // Eliminate any persistences that are not available
    const timedOutPersistences = new Set<PersistenceInternal>();
    const availablePersistences = (
      await Promise.all(
        persistenceHierarchy.map(async persistence => {
          try {
            if (persistence._probeAvailability) {
              const { available, timedOut } =
                await persistence._probeAvailability();
              if (available) {
                return persistence;
              }
              if (timedOut) {
                unreadablePersistences.add(persistence);
                timedOutPersistences.add(persistence);
              }
              return undefined;
            }
            if (await persistence._isAvailable()) {
              return persistence;
            }
          } catch {
            return undefined;
          }
          return undefined;
        })
      )
    ).filter(persistence => persistence) as PersistenceInternal[];

    // Fall back to the first persistence listed, or in memory if none available
    let selectedPersistence =
      availablePersistences[0] ||
      _getInstance<PersistenceInternal>(inMemoryPersistence);

    let userToMigrate: UserInternal | null = null;
    if (foundPersistence && foundUser) {
      if (foundPersistence !== selectedPersistence) {
        userToMigrate = foundUser;
      }
      selectedPersistence = foundPersistence;
    }

    const getInitialUser = ():
      { hasValue: boolean; user: UserInternal | null } | undefined =>
      foundPersistence && foundUser
        ? { hasValue: true, user: foundUser }
        : emptyPersistences.has(selectedPersistence)
          ? { hasValue: true, user: null }
          : undefined;

    // If we find the user in a persistence that does support migration, use
    // that migration path (of only persistences that support migration)
    const migrationHierarchy = availablePersistences.filter(
      p => p._shouldAllowMigration
    );

    // If the persistence does _not_ allow migration, or no migration target is
    // available (and selectedPersistence did not merely time out), return early.
    if (
      !selectedPersistence._shouldAllowMigration ||
      (!migrationHierarchy.length &&
        !timedOutPersistences.has(selectedPersistence))
    ) {
      return new PersistenceUserManager(
        selectedPersistence,
        auth,
        userKey,
        getInitialUser()
      );
    }

    // If the store holding the existing user only failed its availability probe
    // due to a transient timeout (#10691), keep selectedPersistence as the
    // single source of truth instead of copying the user to a lower-priority
    // store, while still purging stale copies in readable secondary stores below.
    if (!timedOutPersistences.has(selectedPersistence)) {
      selectedPersistence = migrationHierarchy[0];
      if (userToMigrate) {
        // This normally shouldn't throw since chosenPersistence.isAvailable() is true, but if it does
        // we'll just let it bubble to surface the error.
        await selectedPersistence._set(key, userToMigrate.toJSON());
      }
    }

    // Attempt to clear the key in other persistences (except those whose _get threw or whose
    // availability probe timed out, so we never delete from a store we couldn't read or that
    // is blocked by another tab) and ignore errors. This helps prevent issues such as users
    // getting stuck with a previous account after signing out and refreshing the tab.
    await Promise.all(
      persistenceHierarchy.map(async persistence => {
        if (
          persistence !== selectedPersistence &&
          !unreadablePersistences.has(persistence)
        ) {
          try {
            await persistence._remove(key);
          } catch {}
        }
      })
    );
    return new PersistenceUserManager(
      selectedPersistence,
      auth,
      userKey,
      getInitialUser()
    );
  }
}
