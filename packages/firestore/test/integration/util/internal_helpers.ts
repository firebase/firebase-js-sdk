/**
 * @license
 * Copyright 2017 Google LLC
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

import {
  CredentialChangeListener,
  CredentialsProvider,
  EmptyAppCheckTokenProvider,
  EmptyAuthCredentialsProvider,
  OAuthToken,
  Token
} from '../../../src/api/credentials';
import { cloneLongPollingOptions } from '../../../src/api/long_polling_options';
import { User } from '../../../src/auth/user';
import { DatabaseId, DatabaseInfo } from '../../../src/core/database_info';
import { newConnection } from '../../../src/platform/connection';
import { newSerializer } from '../../../src/platform/serializer';
import { newDatastore, Datastore } from '../../../src/remote/datastore';
import { AsyncQueue } from '../../../src/util/async_queue';
import { AsyncQueueImpl } from '../../../src/util/async_queue_impl';
import { TestBundleBuilder } from '../../unit/util/bundle_data';
import { collectionReference } from '../../util/api_helpers';
import { key } from '../../util/helpers';
import { getNightlyAccessToken } from '../../util/test_auth';

import {
  Firestore,
  DocumentData,
  PrivateSettings,
  query,
  orderBy,
  limit,
  limitToLast
} from './firebase_export';
import { withTestDbsSettings, PersistenceMode } from './helpers';
import { DEFAULT_PROJECT_ID, DEFAULT_SETTINGS } from './settings';

export function asyncQueue(db: Firestore): AsyncQueueImpl {
  return db._queue as AsyncQueueImpl;
}

export function getDefaultDatabaseInfo(): DatabaseInfo {
  return new DatabaseInfo(
    new DatabaseId(DEFAULT_PROJECT_ID),
    'test-app-id',
    'persistenceKey',
    DEFAULT_SETTINGS.host!,
    !!DEFAULT_SETTINGS.ssl,
    !!DEFAULT_SETTINGS.experimentalForceLongPolling,
    !!DEFAULT_SETTINGS.experimentalAutoDetectLongPolling,
    cloneLongPollingOptions(
      DEFAULT_SETTINGS.experimentalLongPollingOptions ?? {}
    ),
    /*use FetchStreams= */ false,
    /*isUsingEmulator=*/ false,
    undefined
  );
}

/**
 * Test-only CredentialsProvider that attaches an OAuth2 Bearer token from
 * `process.env.FIRESTORE_ACCESS_TOKEN` when targeting the `'nightly'` backend
 * (protected sandbox endpoints), falling back to unauthenticated requests
 * otherwise.
 */
export class TestAuthCredentialsProvider extends EmptyAuthCredentialsProvider {
  protected readonly accessToken: string | undefined;
  protected currentUser: User;

  constructor(accessToken: string | undefined = getNightlyAccessToken()) {
    super();
    this.accessToken = accessToken || undefined;
    this.currentUser = this.accessToken
      ? new User('nightly-ci')
      : User.UNAUTHENTICATED;
  }

  getToken(): Promise<Token | null> {
    if (this.accessToken) {
      const user = this.currentUser.isAuthenticated()
        ? this.currentUser
        : new User('nightly-ci');
      return Promise.resolve(new OAuthToken(this.accessToken, user));
    }
    return super.getToken();
  }

  start(
    asyncQueue: AsyncQueue,
    changeListener: CredentialChangeListener<User>
  ): void {
    const initialUser = this.currentUser;
    asyncQueue.enqueueRetryable(() => changeListener(initialUser));
  }
}

export function withTestDatastore(
  fn: (datastore: Datastore) => Promise<void>,
  authCredentialsProvider: CredentialsProvider<User> = new TestAuthCredentialsProvider(),
  appCheckTokenProvider: CredentialsProvider<string> = new EmptyAppCheckTokenProvider()
): Promise<void> {
  const databaseInfo = getDefaultDatabaseInfo();
  const connection = newConnection(databaseInfo);
  const serializer = newSerializer(databaseInfo.databaseId);
  const datastore = newDatastore(
    authCredentialsProvider,
    appCheckTokenProvider,
    connection,
    serializer
  );
  return fn(datastore);
}

export class MockAuthCredentialsProvider extends TestAuthCredentialsProvider {
  private listener: CredentialChangeListener<User> | null = null;
  private asyncQueue: AsyncQueue | null = null;

  triggerUserChange(newUser: User): void {
    this.currentUser = newUser;
    this.asyncQueue!.enqueueRetryable(async () => this.listener!(newUser));
  }

  start(
    asyncQueue: AsyncQueue,
    listener: CredentialChangeListener<User>
  ): void {
    super.start(asyncQueue, listener);
    this.asyncQueue = asyncQueue;
    this.listener = listener;
  }
}

export function withMockCredentialProviderTestDb(
  persistence: PersistenceMode,
  fn: (
    db: Firestore,
    mockCredential: MockAuthCredentialsProvider
  ) => Promise<void>
): Promise<void> {
  const mockCredentialsProvider = new MockAuthCredentialsProvider();
  const settings: PrivateSettings = {
    ...DEFAULT_SETTINGS,
    credentials: { client: mockCredentialsProvider, type: 'provider' }
  };
  return withTestDbsSettings(
    persistence,
    DEFAULT_PROJECT_ID,
    settings,
    1,
    ([db]) => {
      return fn(db, mockCredentialsProvider);
    }
  );
}

/**
 * Returns a testing bundle string for the given projectId.
 *
 * The function is not referenced by bundle.test.ts, instead the bundle string
 * used there is generated by this function and copied over there. The reason is
 * this function accesses SDK internals, which is not available in
 * test:minified.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function bundleWithTestDocsAndQueries(
  projectId: string = 'test-project'
): string {
  const testDocs: { [key: string]: DocumentData } = {
    a: { k: { stringValue: 'a' }, bar: { integerValue: 1 } },
    b: { k: { stringValue: 'b' }, bar: { integerValue: 2 } }
  };

  const a = key('coll-1/a');
  const b = key('coll-1/b');
  const builder = new TestBundleBuilder(new DatabaseId(projectId));

  builder.addNamedQuery(
    'limit',
    { seconds: 1000, nanos: 9999 },
    query(collectionReference('coll-1'), orderBy('bar', 'desc'), limit(1))
      ._query
  );
  builder.addNamedQuery(
    'limit-to-last',
    { seconds: 1000, nanos: 9999 },
    query(collectionReference('coll-1'), orderBy('bar', 'desc'), limitToLast(1))
      ._query
  );

  builder.addDocumentMetadata(a, { seconds: 1000, nanos: 9999 }, true);
  builder.addDocument(
    a,
    { seconds: 1, nanos: 9 },
    { seconds: 1, nanos: 9 },
    testDocs.a
  );
  builder.addDocumentMetadata(b, { seconds: 1000, nanos: 9999 }, true);
  builder.addDocument(
    b,
    { seconds: 1, nanos: 9 },
    { seconds: 1, nanos: 9 },
    testDocs.b
  );

  return builder
    .build('test-bundle', { seconds: 1001, nanos: 9999 })
    .toString();
}
