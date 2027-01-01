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
import '@firebase/installations';

import { registerMessagingInWindow } from './helpers/register';
import { MessagingService } from './messaging-service';
import {
  getFakeAnalyticsProvider,
  getFakeApp,
  getFakeInstallations
} from './testing/fakes/firebase-dependencies';

describe('MessagingService', () => {
  describe('_delete', () => {
    let messaging: MessagingService;

    beforeEach(() => {
      messaging = new MessagingService(
        getFakeApp(),
        getFakeInstallations(),
        getFakeAnalyticsProvider()
      );
    });

    it('unsubscribes from FID changes and clears the reference', async () => {
      const fidChangeUnsubscribe = vi.fn();
      messaging._fidChangeUnsubscribe = fidChangeUnsubscribe;

      await messaging._delete();

      expect(fidChangeUnsubscribe).toHaveBeenCalledTimes(1);
      expect(messaging._fidChangeUnsubscribe).toBeNull();
    });

    it('removes the message event listener and clears the reference', async () => {
      const messageEventListenerUnsubscribe = vi.fn();
      messaging._messageEventListenerUnsubscribe =
        messageEventListenerUnsubscribe;

      await messaging._delete();

      expect(messageEventListenerUnsubscribe).toHaveBeenCalledTimes(1);
      expect(messaging._messageEventListenerUnsubscribe).toBeNull();
    });

    it('clears a scheduled log queue timer and resets log state', async () => {
      vi.useFakeTimers();
      const flushLogs = vi.fn();
      messaging.logQueue = {
        state: 'scheduled',
        timerId: setTimeout(() => flushLogs(), 10000)
      };
      messaging.logEvents = [{} as (typeof messaging.logEvents)[number]];

      await messaging._delete();
      vi.advanceTimersByTime(10000);

      expect(flushLogs).not.toHaveBeenCalled();
      expect(messaging.logQueue).toEqual({ state: 'stopped' });
      expect(messaging.logEvents).toEqual([]);
    });

    it('resets all message handlers', async () => {
      messaging.onMessageHandler = () => {};
      messaging.onBackgroundMessageHandler = () => {};
      messaging.onRegisteredHandler = () => {};
      messaging.onUnregisteredHandler = () => {};

      await messaging._delete();

      expect(messaging.onMessageHandler).toBeNull();
      expect(messaging.onBackgroundMessageHandler).toBeNull();
      expect(messaging.onRegisteredHandler).toBeNull();
      expect(messaging.onUnregisteredHandler).toBeNull();
    });

    it('resolves when nothing was registered', async () => {
      await expect(messaging._delete()).resolves.toBeUndefined();
    });
  });

  it('removes its service worker message listener when the app is deleted', async () => {
    const addListener = vi.spyOn(navigator.serviceWorker, 'addEventListener');
    const removeListener = vi.spyOn(
      navigator.serviceWorker,
      'removeEventListener'
    );
    registerMessagingInWindow();
    const app = initializeApp(
      {
        apiKey: 'api-key',
        appId: 'app-id',
        messagingSenderId: '1234567890',
        projectId: 'project-id'
      },
      'messaging-listener-cleanup'
    );
    _getProvider(app, 'messaging').getImmediate();
    const messageListeners = addListener.mock.calls.filter(
      ([type]) => type === 'message'
    );
    expect(messageListeners).toHaveLength(1);

    await deleteApp(app);

    expect(removeListener).toHaveBeenCalledWith(
      'message',
      messageListeners[0][1]
    );
  });
});
