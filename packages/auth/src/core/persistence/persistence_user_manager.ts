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
import {
  PersistedBlob,
  PersistenceInternal,
  PersistenceValue
} from '../persistence';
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

const FALLBACK_SYNC_KEY_SUFFIX = 'FallbackSync';

interface FallbackSyncMarker extends PersistedBlob {
  fallbackAuthoritative: true;
}

function isFallbackSyncMarker(
  value: PersistenceValue | null | undefined
): value is FallbackSyncMarker {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as FallbackSyncMarker).fallbackAuthoritative === true
  );
}

export interface PersistenceMutationOptions {
  isExplicitSignOut?: boolean;
  skipFallbackSync?: boolean;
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
  private readonly fullFallbackSyncKey: string;
  private readonly boundEventHandler: () => void;

  private constructor(
    public persistence: PersistenceInternal,
    private readonly auth: AuthInternal,
    private readonly userKey: string,
    private readonly shadowingPersistences: Set<PersistenceInternal> = new Set(),
    private readonly lowerMigrationPersistences: Set<PersistenceInternal> = new Set(),
    private lastAuthoritativeUid: string | null = null,
    private hasUser: boolean = false,
    private hasPendingFallbackMarker: boolean = false
  ) {
    const { config, name } = this.auth;
    this.fullUserKey = _persistenceKeyName(this.userKey, config.apiKey, name);
    this.fullPersistenceKey = _persistenceKeyName(
      KeyName.PERSISTENCE_USER,
      config.apiKey,
      name
    );
    this.fullFallbackSyncKey = _persistenceKeyName(
      `${this.userKey}${FALLBACK_SYNC_KEY_SUFFIX}`,
      config.apiKey,
      name
    );
    this.boundEventHandler = auth._onStorageEvent.bind(auth);
    try {
      this.persistence._addListener(this.fullUserKey, this.boundEventHandler);
    } catch {
      // Best effort; ignore errors if addListener throws
    }
  }

  async setCurrentUser(
    user: UserInternal,
    options?: PersistenceMutationOptions
  ): Promise<void> {
    await this.persistence._set(this.fullUserKey, user.toJSON());
    const uidChanged = user.uid !== this.lastAuthoritativeUid;
    this.lastAuthoritativeUid = user.uid;
    this.hasUser = true;

    if (!options?.skipFallbackSync && uidChanged) {
      await this.syncShadowingPersistences();
      await this.clearLowerMigrationFallbackMarkers();
    }
  }

  async getCurrentUser(): Promise<UserInternal | null> {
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

  async removeCurrentUser(options?: PersistenceMutationOptions): Promise<void> {
    await this.persistence._remove(this.fullUserKey);
    const shouldSync =
      !options?.skipFallbackSync &&
      (this.hasUser ||
        Boolean(options?.isExplicitSignOut) ||
        this.hasPendingFallbackMarker);
    this.hasUser = false;
    this.lastAuthoritativeUid = null;

    if (shouldSync) {
      await this.syncShadowingPersistences();
      await this.clearLowerMigrationFallbackMarkers();
    }
  }

  private async syncShadowingPersistences(): Promise<void> {
    if (this.shadowingPersistences.size === 0) {
      return;
    }

    let wroteMarker = false;
    if (this.persistence._shouldAllowMigration) {
      try {
        await this.persistence._set(this.fullFallbackSyncKey, {
          fallbackAuthoritative: true
        });
        wroteMarker = true;
        this.hasPendingFallbackMarker = true;
      } catch {
        // Best effort; still try direct removal below.
      }
    }

    let allCleared = true;
    await Promise.all(
      Array.from(this.shadowingPersistences).map(async persistence => {
        try {
          if (persistence._fastRemove) {
            await persistence._fastRemove(this.fullUserKey);
          } else {
            await persistence._remove(this.fullUserKey);
          }
        } catch {
          allCleared = false;
        }
      })
    );

    if (allCleared && (wroteMarker || this.hasPendingFallbackMarker)) {
      this.hasPendingFallbackMarker = false;
      if (this.persistence._shouldAllowMigration) {
        try {
          await this.persistence._remove(this.fullFallbackSyncKey);
        } catch {}
      }
    }
  }

  private async clearLowerMigrationFallbackMarkers(): Promise<void> {
    if (this.lowerMigrationPersistences.size === 0) {
      return;
    }
    await Promise.all(
      Array.from(this.lowerMigrationPersistences).map(async persistence => {
        try {
          const marker = await persistence._get<PersistenceValue>(
            this.fullFallbackSyncKey
          );
          if (isFallbackSyncMarker(marker)) {
            await persistence._remove(this.fullFallbackSyncKey);
            await persistence._remove(this.fullUserKey);
          }
        } catch {}
      })
    );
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

    const previousPersistence = this.persistence;
    const currentUser = await this.getCurrentUser();
    await this.removeCurrentUser();

    const wasShadowing = this.shadowingPersistences.delete(newPersistence);
    this.persistence = newPersistence;

    if (currentUser) {
      await this.setCurrentUser(currentUser);
      if (
        wasShadowing &&
        this.shadowingPersistences.size === 0 &&
        previousPersistence._shouldAllowMigration
      ) {
        this.hasPendingFallbackMarker = false;
        await previousPersistence
          ._remove(this.fullFallbackSyncKey)
          .catch(() => {});
      }
    }
  }

  delete(): void {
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
    const fallbackSyncKey = _persistenceKeyName(
      `${userKey}${FALLBACK_SYNC_KEY_SUFFIX}`,
      auth.config.apiKey,
      auth.name
    );

    // Check if a fallback migration store (index > 0) recorded an authoritative
    // state change (sign-out or account switch) while a higher-priority store
    // such as IndexedDB could not be updated (#10691).
    let authoritativeIndex = -1;
    for (let i = 1; i < persistenceHierarchy.length; i++) {
      const candidate = persistenceHierarchy[i];
      if (!candidate._shouldAllowMigration) {
        continue;
      }
      try {
        const marker = await candidate._get<PersistenceValue>(fallbackSyncKey);
        if (isFallbackSyncMarker(marker)) {
          authoritativeIndex = i;
        }
      } catch {}
    }

    const stalePersistences = new Set<PersistenceInternal>();
    for (let i = 0; i < authoritativeIndex; i++) {
      stalePersistences.add(persistenceHierarchy[i]);
    }

    // Search for an existing user across all persistences before running `_isAvailable()`.
    // `_get` only opens a `readonly` transaction in IndexedDB, whereas `_isAvailable()` opens
    // a `readwrite` transaction; if another tab is suspended holding a `readonly` transaction
    // (#10540), queuing a `readwrite` transaction first blocks subsequent `readonly` transactions
    // in the browser's IndexedDB lock manager.
    let foundUser: UserInternal | null = null;
    let foundPersistence: PersistenceInternal | null = null;
    const unreadablePersistences = new Set<PersistenceInternal>();
    const searchStart = authoritativeIndex >= 0 ? authoritativeIndex : 0;
    const searchEnd =
      authoritativeIndex >= 0
        ? authoritativeIndex + 1
        : persistenceHierarchy.length;

    for (let i = searchStart; i < searchEnd; i++) {
      const persistence = persistenceHierarchy[i];
      let blob: PersistedBlob | string | null = null;
      try {
        blob = await persistence._get<PersistedBlob | string>(key);
      } catch {
        unreadablePersistences.add(persistence);
        continue;
      }
      try {
        if (blob) {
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
        }
      } catch {}
    }

    // Eliminate any persistences that are not available
    const availablePersistences = (
      await Promise.all(
        persistenceHierarchy.map(async persistence => {
          try {
            if (await persistence._isAvailable()) {
              return persistence;
            }
            if (persistence._lastProbeTimedOut) {
              unreadablePersistences.add(persistence);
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

    // If we find the user in a persistence that does support migration, use
    // that migration path (of only persistences that support migration)
    const migrationHierarchy = availablePersistences.filter(
      p => p._shouldAllowMigration
    );

    const buildManager = (
      chosen: PersistenceInternal,
      extraUncleaned: Iterable<PersistenceInternal>,
      keepFallbackMarker: boolean
    ): PersistenceUserManager => {
      const chosenIndex = persistenceHierarchy.indexOf(chosen);
      const shadowing = new Set<PersistenceInternal>(extraUncleaned);
      const limit =
        chosenIndex >= 0 ? chosenIndex : persistenceHierarchy.length;
      for (let i = 0; i < limit; i++) {
        if (persistenceHierarchy[i] !== chosen) {
          shadowing.add(persistenceHierarchy[i]);
        }
      }
      shadowing.delete(chosen);

      const lowerMigration = new Set<PersistenceInternal>();
      if (chosenIndex >= 0) {
        for (let i = chosenIndex + 1; i < persistenceHierarchy.length; i++) {
          if (persistenceHierarchy[i]._shouldAllowMigration) {
            lowerMigration.add(persistenceHierarchy[i]);
          }
        }
      }

      return new PersistenceUserManager(
        chosen,
        auth,
        userKey,
        shadowing,
        lowerMigration,
        foundUser?.uid ?? null,
        foundUser !== null,
        keepFallbackMarker
      );
    };

    // If the persistence does _not_ allow migration, just finish off here
    if (
      !selectedPersistence._shouldAllowMigration ||
      !migrationHierarchy.length
    ) {
      return buildManager(
        selectedPersistence,
        stalePersistences,
        authoritativeIndex >= 0
      );
    }

    selectedPersistence = migrationHierarchy[0];
    if (userToMigrate) {
      // This normally shouldn't throw since chosenPersistence.isAvailable() is true, but if it does
      // we'll just let it bubble to surface the error.
      await selectedPersistence._set(key, userToMigrate.toJSON());
      stalePersistences.delete(selectedPersistence);
    } else if (stalePersistences.has(selectedPersistence)) {
      // A fallback store recorded an authoritative sign-out while this higher-priority
      // store was blocked. Clear the stale user before trusting selectedPersistence.
      try {
        await selectedPersistence._remove(key);
        stalePersistences.delete(selectedPersistence);
      } catch {
        unreadablePersistences.add(selectedPersistence);
        const authoritativePersistence =
          authoritativeIndex >= 0
            ? persistenceHierarchy[authoritativeIndex]
            : undefined;
        selectedPersistence =
          authoritativePersistence &&
          availablePersistences.includes(authoritativePersistence)
            ? authoritativePersistence
            : _getInstance<PersistenceInternal>(inMemoryPersistence);
      }
    }

    // Attempt to clear the key in other persistences (except those whose _get threw or whose
    // _isAvailable() probe timed out, so we never delete from a store we couldn't read or that
    // is blocked by another tab) and ignore errors. This helps prevent issues such as users
    // getting stuck with a previous account after signing out and refreshing the tab.
    const uncleanedPersistences = new Set<PersistenceInternal>(
      stalePersistences
    );
    await Promise.all(
      persistenceHierarchy.map(async persistence => {
        if (persistence === selectedPersistence) {
          return;
        }
        if (unreadablePersistences.has(persistence)) {
          uncleanedPersistences.add(persistence);
          return;
        }
        try {
          await persistence._remove(key);
          uncleanedPersistences.delete(persistence);
        } catch {
          uncleanedPersistences.add(persistence);
        }
      })
    );

    let keepFallbackMarker = false;
    if (authoritativeIndex >= 0) {
      const authoritativePersistence = persistenceHierarchy[authoritativeIndex];
      let higherStillUncleaned = false;
      for (let i = 0; i < authoritativeIndex; i++) {
        if (uncleanedPersistences.has(persistenceHierarchy[i])) {
          higherStillUncleaned = true;
          break;
        }
      }
      if (higherStillUncleaned) {
        keepFallbackMarker = true;
      } else {
        try {
          await authoritativePersistence._remove(fallbackSyncKey);
        } catch {}
      }
    }

    return buildManager(
      selectedPersistence,
      uncleanedPersistences,
      keepFallbackMarker
    );
  }
}
