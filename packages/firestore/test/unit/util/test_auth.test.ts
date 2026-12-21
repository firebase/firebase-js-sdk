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

import { _getProvider, deleteApp, initializeApp } from '@firebase/app';

import {
  attachTestAuthIfConfigured,
  getNightlyAccessToken
} from '../../util/test_auth';

describe('getNightlyAccessToken', () => {
  it('returns the token only when FIRESTORE_TARGET_BACKEND is nightly', () => {
    expect(
      getNightlyAccessToken({
        FIRESTORE_TARGET_BACKEND: 'nightly',
        FIRESTORE_ACCESS_TOKEN: 'test-token'
      })
    ).toBe('test-token');
  });

  it('ignores FIRESTORE_ACCESS_TOKEN for non-nightly backends', () => {
    expect(
      getNightlyAccessToken({
        FIRESTORE_TARGET_BACKEND: 'emulator',
        FIRESTORE_ACCESS_TOKEN: 'test-token'
      })
    ).toBeUndefined();
    expect(
      getNightlyAccessToken({
        FIRESTORE_TARGET_BACKEND: 'prod',
        FIRESTORE_ACCESS_TOKEN: 'test-token'
      })
    ).toBeUndefined();
    expect(
      getNightlyAccessToken({
        FIRESTORE_ACCESS_TOKEN: 'test-token'
      })
    ).toBeUndefined();
  });

  it('returns undefined when FIRESTORE_ACCESS_TOKEN is unset or empty', () => {
    expect(
      getNightlyAccessToken({
        FIRESTORE_TARGET_BACKEND: 'nightly'
      })
    ).toBeUndefined();
    expect(
      getNightlyAccessToken({
        FIRESTORE_TARGET_BACKEND: 'nightly',
        FIRESTORE_ACCESS_TOKEN: ''
      })
    ).toBeUndefined();
  });
});

describe('attachTestAuthIfConfigured', () => {
  let appSeq = 0;

  it('does not attach auth-internal for non-nightly backends', async () => {
    const app = initializeApp(
      { apiKey: 'fake-api-key', projectId: 'test-project' },
      `test-auth-non-nightly-${appSeq++}`
    );
    try {
      attachTestAuthIfConfigured(app, {
        FIRESTORE_TARGET_BACKEND: 'emulator',
        FIRESTORE_ACCESS_TOKEN: 'dummy-token'
      });
      expect(_getProvider(app, 'auth-internal').isInitialized()).toBe(false);
    } finally {
      await deleteApp(app);
    }
  });

  it('attaches auth-internal for the nightly backend', async () => {
    const app = initializeApp(
      { apiKey: 'fake-api-key', projectId: 'test-project' },
      `test-auth-nightly-${appSeq++}`
    );
    try {
      attachTestAuthIfConfigured(app, {
        FIRESTORE_TARGET_BACKEND: 'nightly',
        FIRESTORE_ACCESS_TOKEN: 'nightly-token'
      });
      const provider = _getProvider(app, 'auth-internal');
      expect(provider.isInitialized()).toBe(true);
      const auth = provider.getImmediate() as {
        getToken: () => Promise<{ accessToken: string } | null>;
      };
      expect(await auth.getToken()).toEqual({ accessToken: 'nightly-token' });
    } finally {
      await deleteApp(app);
    }
  });
});
