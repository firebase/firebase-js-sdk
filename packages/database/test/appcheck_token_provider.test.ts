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

import type { FirebaseApp, FirebaseServerApp } from '@firebase/app';
import type {
  AppCheckInternalComponentName,
  FirebaseAppCheckInternal
} from '@firebase/app-check-interop-types';
import type { Provider } from '@firebase/component';
import { describe, expect, it, vi } from 'vitest';

import { AppCheckTokenProvider } from '../src/core/AppCheckTokenProvider';

function createMockAppCheckProvider(
  token: string
): Provider<AppCheckInternalComponentName> {
  const appCheck: FirebaseAppCheckInternal = {
    getToken: vi.fn(async () => ({ token })),
    getLimitedUseToken: vi.fn(async () => ({ token })),
    addTokenListener: vi.fn(),
    removeTokenListener: vi.fn()
  };
  return {
    getImmediate: vi.fn(() => appCheck),
    get: vi.fn(async () => appCheck)
  } as unknown as Provider<AppCheckInternalComponentName>;
}

describe('AppCheckTokenProvider', () => {
  it('uses settings.appCheckToken for FirebaseServerApp instances', async () => {
    const serverApp = {
      name: 'server-app',
      options: {},
      automaticDataCollectionEnabled: false,
      settings: { appCheckToken: 'server-app-check-token' }
    } as unknown as FirebaseServerApp;
    const provider = createMockAppCheckProvider('provider-token');

    const tokenProvider = new AppCheckTokenProvider(serverApp, provider);

    await expect(tokenProvider.getToken()).resolves.toEqual({
      token: 'server-app-check-token'
    });
    expect(() => tokenProvider.getToken(true)).toThrow(
      'Attempted reuse of `FirebaseServerApp.appCheckToken` after previous usage failed.'
    );
  });

  it('falls back to appCheckProvider when settings.appCheckToken is absent', async () => {
    const serverAppWithoutToken = {
      name: 'server-app-no-token',
      options: {},
      automaticDataCollectionEnabled: false,
      settings: {}
    } as unknown as FirebaseServerApp;
    const provider = createMockAppCheckProvider('provider-token');

    const tokenProvider = new AppCheckTokenProvider(
      serverAppWithoutToken,
      provider
    );

    await expect(tokenProvider.getToken()).resolves.toEqual({
      token: 'provider-token'
    });
  });

  it('delegates to appCheckProvider for standard FirebaseApp instances', async () => {
    const app = {
      name: 'client-app',
      options: {},
      automaticDataCollectionEnabled: false
    } as unknown as FirebaseApp;
    const provider = createMockAppCheckProvider('client-provider-token');

    const tokenProvider = new AppCheckTokenProvider(app, provider);

    await expect(tokenProvider.getToken()).resolves.toEqual({
      token: 'client-provider-token'
    });
  });
});
