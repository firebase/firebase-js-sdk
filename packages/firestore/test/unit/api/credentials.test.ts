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

import { FirebaseApp } from '@firebase/app';
import {
  AppCheckTokenListener,
  AppCheckTokenResult,
  FirebaseAppCheckInternal
} from '@firebase/app-check-interop-types';
import {
  Component,
  ComponentContainer,
  ComponentType
} from '@firebase/component';

import {
  CredentialChangeListener,
  FirebaseAppCheckTokenProvider
} from '../../../src/api/credentials';
import {
  AsyncQueueImpl,
  newAsyncQueue
} from '../../../src/util/async_queue_impl';

// Internal App Check token results can include `internalError` alongside a
// still-valid token; the interop d.ts omits it.
type InternalAppCheckTokenResult = AppCheckTokenResult & {
  readonly internalError?: Error;
};

describe('FirebaseAppCheckTokenProvider', () => {
  let asyncQueue: AsyncQueueImpl;
  let tokenProvider: FirebaseAppCheckTokenProvider;
  let registeredListener: AppCheckTokenListener | undefined;
  let getTokenMock: ReturnType<
    typeof vi.fn<FirebaseAppCheckInternal['getToken']>
  >;
  let changeListener: ReturnType<
    typeof vi.fn<CredentialChangeListener<string>>
  >;

  beforeEach(async () => {
    asyncQueue = newAsyncQueue() as AsyncQueueImpl;
    registeredListener = undefined;
    getTokenMock = vi
      .fn<FirebaseAppCheckInternal['getToken']>()
      .mockResolvedValue({ token: 'real-token-1' });
    changeListener = vi
      .fn<CredentialChangeListener<string>>()
      .mockResolvedValue();

    const fakeAppCheck: FirebaseAppCheckInternal = {
      getToken: getTokenMock,
      getLimitedUseToken: vi.fn(),
      addTokenListener: listener => {
        registeredListener = listener;
      },
      removeTokenListener: listener => {
        if (registeredListener === listener) {
          registeredListener = undefined;
        }
      }
    };

    const container = new ComponentContainer('test-container');
    container.addComponent(
      new Component(
        'app-check-internal',
        () => fakeAppCheck,
        'PRIVATE' as ComponentType.PRIVATE
      )
    );
    const app = {
      name: '[DEFAULT]',
      options: {},
      automaticDataCollectionEnabled: false
    } as FirebaseApp;

    tokenProvider = new FirebaseAppCheckTokenProvider(
      app,
      container.getProvider('app-check-internal')
    );
    tokenProvider.start(asyncQueue, changeListener);
    // Allow start()'s setTimeout(0) registration fallback to detect App Check.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(registeredListener).toBeDefined();
  });

  afterEach(async () => {
    tokenProvider.shutdown();
    await asyncQueue.drain();
  });

  async function emitToken(result: InternalAppCheckTokenResult): Promise<void> {
    registeredListener!(result);
    await asyncQueue.drain();
  }

  it('does not call changeListener on an error result after a real token', async () => {
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);
    expect(changeListener).toHaveBeenCalledWith('real-token-1');

    await emitToken({
      token: 'dummy-error-token',
      error: new Error('App Check failed')
    });
    expect(changeListener).toHaveBeenCalledTimes(1);
  });

  it('calls changeListener once when App Check recovers to a new real token', async () => {
    await emitToken({ token: 'real-token-1' });
    await emitToken({
      token: 'dummy-error-token',
      error: new Error('App Check failed')
    });
    await emitToken({
      token: 'dummy-error-token',
      error: new Error('Still failing')
    });

    await emitToken({ token: 'real-token-2' });
    expect(changeListener).toHaveBeenCalledTimes(2);
    expect(changeListener).toHaveBeenNthCalledWith(1, 'real-token-1');
    expect(changeListener).toHaveBeenNthCalledWith(2, 'real-token-2');
  });

  it('does not call changeListener on internalError with the same token', async () => {
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);

    await emitToken({
      token: 'real-token-1',
      internalError: new Error('Proactive refresh failed')
    });
    expect(changeListener).toHaveBeenCalledTimes(1);
  });

  it('calls changeListener once on internalError with a new valid token', async () => {
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);

    await emitToken({
      token: 'real-token-2',
      internalError: new Error('Proactive refresh failed')
    });
    expect(changeListener).toHaveBeenCalledTimes(2);
    expect(changeListener).toHaveBeenNthCalledWith(2, 'real-token-2');
  });

  it('does not call changeListener on a first-ever error result', async () => {
    await emitToken({
      token: 'dummy-error-token',
      error: new Error('Initial App Check failure')
    });
    expect(changeListener).not.toHaveBeenCalled();

    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);
    expect(changeListener).toHaveBeenCalledWith('real-token-1');
  });

  it('does not overwrite latestAppCheckToken when getToken() receives an error result', async () => {
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);

    getTokenMock.mockResolvedValueOnce({
      token: 'dummy-error-token',
      error: new Error('Exchange failed')
    });
    const token = await tokenProvider.getToken();
    expect(token?.headers.get('x-firebase-appcheck')).toBe('dummy-error-token');

    // Re-emitting the prior valid token should not trigger a restart, while a
    // genuinely new token on recovery still triggers one restart.
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);

    await emitToken({ token: 'real-token-2' });
    expect(changeListener).toHaveBeenCalledTimes(2);
    expect(changeListener).toHaveBeenNthCalledWith(2, 'real-token-2');
  });

  it('updates latestAppCheckToken when getToken() receives a real token', async () => {
    await emitToken({ token: 'real-token-1' });
    expect(changeListener).toHaveBeenCalledTimes(1);

    getTokenMock.mockResolvedValueOnce({ token: 'real-token-2' });
    const token = await tokenProvider.getToken();
    expect(token?.headers.get('x-firebase-appcheck')).toBe('real-token-2');

    // A subsequent listener notification for the token already retrieved by
    // getToken() should not trigger a redundant restart.
    await emitToken({ token: 'real-token-2' });
    expect(changeListener).toHaveBeenCalledTimes(1);
  });
});
