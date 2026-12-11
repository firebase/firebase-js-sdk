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

import { PopupRedirectResolver } from '../../model/public_types';
import { OperationType, ProviderId } from '../../model/enums';

import { FirebaseError } from '@firebase/util';

import { delay } from '../../../test/helpers/delay';
import { BASE_AUTH_EVENT } from '../../../test/helpers/iframe_event';
import { testAuth, testUser, TestAuth } from '../../../test/helpers/mock_auth';
import { makeMockPopupRedirectResolver } from '../../../test/helpers/mock_popup_redirect_resolver';
import { stubTimeouts, TimerMap } from '../../../test/helpers/timeout_stub';
import {
  AuthEvent,
  AuthEventType,
  PopupRedirectResolverInternal
} from '../../model/popup_redirect';
import { UserInternal } from '../../model/user';
import { AuthEventManager } from '../../core/auth/auth_event_manager';
import { AuthErrorCode } from '../../core/errors';
import { OAuthProvider } from '../../core/providers/oauth';
import { UserCredentialImpl } from '../../core/user/user_credential_impl';
import * as eid from '../../core/util/event_id';
import { AuthPopup } from '../util/popup';
import * as idpTasks from '../../core/strategies/idp';
import {
  _Timeout,
  _POLL_WINDOW_CLOSE_TIMEOUT,
  linkWithPopup,
  reauthenticateWithPopup,
  signInWithPopup
} from './popup';
import { _getInstance } from '../../core/util/instantiator';
import { _createError } from '../../core/util/assert';

vi.mock('../../core/util/event_id', { spy: true });
vi.mock('../../core/strategies/idp', { spy: true });
const MATCHING_EVENT_ID = 'matching-event-id';
const OTHER_EVENT_ID = 'wrong-id';

describe('platform_browser/strategies/popup', () => {
  let resolver: PopupRedirectResolver;
  let provider: OAuthProvider;
  let eventManager: AuthEventManager;
  let authPopup: AuthPopup;
  let underlyingWindow: { closed: boolean };
  let auth: TestAuth;
  let idpStubs: any;
  let pendingTimeouts: TimerMap;

  beforeEach(async () => {
    vi.resetAllMocks();
    auth = await testAuth();
    eventManager = new AuthEventManager(auth);
    underlyingWindow = { closed: false };
    authPopup = new AuthPopup(underlyingWindow as Window);
    provider = new OAuthProvider(ProviderId.GOOGLE);
    resolver = makeMockPopupRedirectResolver(eventManager, authPopup);
    idpStubs = idpTasks;
    vi.spyOn(eid, '_generateEventId').mockReturnValue(MATCHING_EVENT_ID);
    pendingTimeouts = stubTimeouts();
    vi.spyOn(window, 'clearTimeout');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function iframeEvent(event: Partial<AuthEvent>): void {
    // Push the dispatch out of the synchronous flow
    delay(() => {
      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        ...event
      });
    });
  }

  describe('signInWithPopup', () => {
    it('completes the full flow', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider, resolver);
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('completes the full flow with default resolver', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      auth._popupRedirectResolver = _getInstance(resolver);
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider);
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('errors if resolver not provided and not on auth', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise2 = signInWithPopup(auth, provider);
      await expect(promise2).rejects.toThrow('auth/argument-error');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('ignores events for another event id', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider, resolver);
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP,
        eventId: OTHER_EVENT_ID,
        error: {
          code: 'auth/internal-error',
          message: '',
          name: ''
        }
      });

      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP,
        eventId: MATCHING_EVENT_ID
      });
      expect(await promise).toBe(cred);
    });

    it('does not call idp tasks if event is error', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider, resolver);
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP,
        eventId: MATCHING_EVENT_ID,
        error: {
          code: 'auth/invalid-app-credential',
          message: '',
          name: ''
        }
      });
      await expect(promise).rejects.toThrow('auth/invalid-app-credential');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
      expect(idpStubs._signIn).not.toHaveBeenCalled();
    });

    it('does not error if the poll timeout trips', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
      });
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('does error if the poll timeout and event timeout trip', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const promise = signInWithPopup(auth, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
        pendingTimeouts[_Timeout.AUTH_EVENT]();
      });
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      await expect(promise).rejects.toThrow('auth/popup-closed-by-user');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('errors if webstorage support comes back negative', async () => {
      resolver = makeMockPopupRedirectResolver(eventManager, authPopup, false);
      const promise2 = signInWithPopup(auth, provider, resolver);
      await expect(promise2).rejects.toThrow('auth/web-storage-unsupported');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('passes any errors from idp task', async () => {
      idpStubs._signIn.mockRejectedValue(
        _createError(auth, AuthErrorCode.INVALID_APP_ID)
      );
      const promise = signInWithPopup(auth, provider, resolver);
      iframeEvent({
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });

      await expect(promise).rejects.toThrow('auth/invalid-app-id');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('cancels the task if called consecutively', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));
      const firstPromise = signInWithPopup(auth, provider, resolver);
      const secondPromise = signInWithPopup(auth, provider, resolver);
      iframeEvent({
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      await expect(firstPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await expect(firstPromise).rejects.toBeInstanceOf(FirebaseError);
      expect(await secondPromise).toBe(cred);
    });
  });

  describe('linkWithPopup', () => {
    let user: UserInternal;
    beforeEach(() => {
      user = testUser(auth, 'uid');
    });

    it('completes the full flow', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('completes the full flow with default resolver', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      user.auth._popupRedirectResolver = _getInstance(resolver);
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider);
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('errors if resolver not provided and not on auth', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise2 = linkWithPopup(user, provider);
      await expect(promise2).rejects.toThrow('auth/argument-error');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('ignores events for another event id', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP,
        eventId: OTHER_EVENT_ID,
        error: {
          code: 'auth/internal-error',
          message: '',
          name: ''
        }
      });

      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP,
        eventId: MATCHING_EVENT_ID
      });
      expect(await promise).toBe(cred);
    });

    it('does not call idp tasks if event is error', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP,
        eventId: MATCHING_EVENT_ID,
        error: {
          code: 'auth/invalid-app-credential',
          message: '',
          name: ''
        }
      });
      await expect(promise).rejects.toThrow('auth/invalid-app-credential');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
      expect(idpStubs._link).not.toHaveBeenCalled();
    });

    it('does not error if the poll timeout trips', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
      });
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('does error if the poll timeout and event timeout trip', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const promise = linkWithPopup(user, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
        pendingTimeouts[_Timeout.AUTH_EVENT]();
      });
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP
      });
      await expect(promise).rejects.toThrow('auth/popup-closed-by-user');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('errors if webstorage support comes back negative', async () => {
      resolver = makeMockPopupRedirectResolver(eventManager, authPopup, false);
      const promise2 = linkWithPopup(user, provider, resolver);
      await expect(promise2).rejects.toThrow('auth/web-storage-unsupported');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('passes any errors from idp task', async () => {
      idpStubs._link.mockRejectedValue(
        _createError(auth, AuthErrorCode.INVALID_APP_ID)
      );
      const promise = linkWithPopup(user, provider, resolver);
      iframeEvent({
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.LINK_VIA_POPUP
      });

      await expect(promise).rejects.toThrow('auth/invalid-app-id');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('cancels the task if called consecutively', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      idpStubs._link.mockReturnValue(Promise.resolve(cred));
      const firstPromise = linkWithPopup(user, provider, resolver);
      const secondPromise = linkWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.LINK_VIA_POPUP
      });
      await expect(firstPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await expect(firstPromise).rejects.toBeInstanceOf(FirebaseError);
      expect(await secondPromise).toBe(cred);
    });
  });

  describe('reauthenticateWithPopup', () => {
    let user: UserInternal;
    beforeEach(() => {
      user = testUser(auth, 'uid');
    });

    it('completes the full flow', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('completes the full flow with default resolver', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      user.auth._popupRedirectResolver = _getInstance(resolver);
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider);
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('errors if resolver not provided and not on auth', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise2 = reauthenticateWithPopup(user, provider);
      await expect(promise2).rejects.toThrow('auth/argument-error');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('ignores events for another event id', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP,
        eventId: OTHER_EVENT_ID,
        error: {
          code: 'auth/internal-error',
          message: '',
          name: ''
        }
      });

      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP,
        eventId: MATCHING_EVENT_ID
      });
      expect(await promise).toBe(cred);
    });

    it('does not call idp tasks if event is error', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP,
        eventId: MATCHING_EVENT_ID,
        error: {
          code: 'auth/invalid-app-credential',
          message: '',
          name: ''
        }
      });
      await expect(promise).rejects.toThrow('auth/invalid-app-credential');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
      expect(idpStubs._reauth).not.toHaveBeenCalled();
    });

    it('does not error if the poll timeout trips', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
      });
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      expect(await promise).toBe(cred);
    });

    it('errors if webstorage support comes back negative', async () => {
      resolver = makeMockPopupRedirectResolver(eventManager, authPopup, false);
      const promise2 = reauthenticateWithPopup(user, provider, resolver);
      await expect(promise2).rejects.toThrow('auth/web-storage-unsupported');
      await expect(promise2).rejects.toBeInstanceOf(FirebaseError);
    });

    it('does error if the poll timeout and event timeout trip', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const promise = reauthenticateWithPopup(user, provider, resolver);
      delay(() => {
        underlyingWindow.closed = true;
        pendingTimeouts[_POLL_WINDOW_CLOSE_TIMEOUT.get()]();
        pendingTimeouts[_Timeout.AUTH_EVENT]();
      });
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      await expect(promise).rejects.toThrow('auth/popup-closed-by-user');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('passes any errors from idp task', async () => {
      idpStubs._reauth.mockRejectedValue(
        _createError(auth, AuthErrorCode.INVALID_APP_ID)
      );
      const promise = reauthenticateWithPopup(user, provider, resolver);
      iframeEvent({
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.REAUTH_VIA_POPUP
      });

      await expect(promise).rejects.toThrow('auth/invalid-app-id');
      await expect(promise).rejects.toBeInstanceOf(FirebaseError);
    });

    it('cancels the task if called consecutively', async () => {
      const cred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      idpStubs._reauth.mockReturnValue(Promise.resolve(cred));
      const firstPromise = reauthenticateWithPopup(user, provider, resolver);
      const secondPromise = reauthenticateWithPopup(user, provider, resolver);
      iframeEvent({
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      await expect(firstPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await expect(firstPromise).rejects.toBeInstanceOf(FirebaseError);
      expect(await secondPromise).toBe(cred);
    });
  });

  describe('popup close race and cancellation timing', () => {
    beforeEach(() => {
      // Restore stubTimeouts() spies so Vitest fake timers control real setTimeout/clearTimeout.
      vi.mocked(window.setTimeout).mockRestore();
      vi.mocked(window.clearTimeout).mockRestore();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function flushMicrotasks(): Promise<void> {
      await vi.advanceTimersByTimeAsync(0);
    }

    it('stops cancellation poll once matching auth event arrives so slow signInWithPopup succeeds', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      let resolveSignIn!: (c: UserCredentialImpl) => void;
      idpStubs._signIn.mockReturnValue(
        new Promise<UserCredentialImpl>(resolve => {
          resolveSignIn = resolve;
        })
      );

      let settled: string | Error | null = null;
      const promise = signInWithPopup(auth, provider, resolver);
      promise.then(
        () => {
          settled = 'resolved';
        },
        err => {
          settled = err as Error;
        }
      );
      await flushMicrotasks();

      // Popup posts matching event and immediately closes (e.g. mobile Safari/Chrome, Firefox).
      expect(vi.getTimerCount()).toBe(1);
      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      expect(vi.getTimerCount()).toBe(0);
      underlyingWindow.closed = true;

      // Advance well past both poll interval and legacy 8s timeout while _signIn is still pending.
      await vi.advanceTimersByTimeAsync(20_000);
      expect(settled).toBeNull();

      resolveSignIn(cred);
      await expect(promise).resolves.toBe(cred);
    });

    it('cancels an already-armed AUTH_EVENT grace timer when matching auth event arrives', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      let resolveSignIn!: (c: UserCredentialImpl) => void;
      idpStubs._signIn.mockReturnValue(
        new Promise<UserCredentialImpl>(resolve => {
          resolveSignIn = resolve;
        })
      );

      let settled: string | Error | null = null;
      const promise = signInWithPopup(auth, provider, resolver);
      promise.then(
        () => {
          settled = 'resolved';
        },
        err => {
          settled = err as Error;
        }
      );
      await flushMicrotasks();

      // Popup closes before event arrives; poll detects closure and arms AUTH_EVENT grace timer.
      underlyingWindow.closed = true;
      await vi.advanceTimersByTimeAsync(_POLL_WINDOW_CLOSE_TIMEOUT.get());
      await vi.advanceTimersByTimeAsync(500);

      // Matching event arrives inside the grace window, but the IDP exchange takes 20s.
      expect(vi.getTimerCount()).toBe(1);
      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(20_000);
      expect(settled).toBeNull();

      resolveSignIn(cred);
      await expect(promise).resolves.toBe(cred);
    });

    it('stops cancellation poll for linkWithPopup and reauthenticateWithPopup', async () => {
      const user = testUser(auth, 'uid');

      const linkCred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.LINK
      });
      let resolveLink!: (c: UserCredentialImpl) => void;
      idpStubs._link.mockReturnValue(
        new Promise<UserCredentialImpl>(resolve => {
          resolveLink = resolve;
        })
      );

      const linkPromise = linkWithPopup(user, provider, resolver);
      let linkSettled: unknown = null;
      linkPromise.then(
        () => (linkSettled = 'resolved'),
        e => (linkSettled = e)
      );
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.LINK_VIA_POPUP
      });
      underlyingWindow.closed = true;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(linkSettled).toBeNull();
      resolveLink(linkCred);
      await expect(linkPromise).resolves.toBe(linkCred);

      underlyingWindow.closed = false;
      const reauthCred = new UserCredentialImpl({
        user,
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.REAUTHENTICATE
      });
      let resolveReauth!: (c: UserCredentialImpl) => void;
      idpStubs._reauth.mockReturnValue(
        new Promise<UserCredentialImpl>(resolve => {
          resolveReauth = resolve;
        })
      );

      const reauthPromise = reauthenticateWithPopup(user, provider, resolver);
      let reauthSettled: unknown = null;
      reauthPromise.then(
        () => (reauthSettled = 'resolved'),
        e => (reauthSettled = e)
      );
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.REAUTH_VIA_POPUP
      });
      underlyingWindow.closed = true;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(reauthSettled).toBeNull();
      resolveReauth(reauthCred);
      await expect(reauthPromise).resolves.toBe(reauthCred);
    });

    it('rejects genuine popup close after a 2000ms AUTH_EVENT grace period', async () => {
      expect(_Timeout.AUTH_EVENT).toBe(2000);

      let settled: string | Error | null = null;
      const promise = signInWithPopup(auth, provider, resolver);
      promise.then(
        () => {
          settled = 'resolved';
        },
        err => {
          settled = err as Error;
        }
      );
      await flushMicrotasks();

      underlyingWindow.closed = true;
      // Poll detects closure at _POLL_WINDOW_CLOSE_TIMEOUT (2000ms) and arms 2000ms grace.
      await vi.advanceTimersByTimeAsync(_POLL_WINDOW_CLOSE_TIMEOUT.get());
      await vi.advanceTimersByTimeAsync(1999);
      expect(settled).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      await expect(promise).rejects.toThrow('auth/popup-closed-by-user');
    });

    it('does not stop cancellation poll on non-matching auth events', async () => {
      const promise = signInWithPopup(auth, provider, resolver);
      promise.catch(() => {});
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: OTHER_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      underlyingWindow.closed = true;

      await vi.advanceTimersByTimeAsync(
        _POLL_WINDOW_CLOSE_TIMEOUT.get() + _Timeout.AUTH_EVENT
      );
      await expect(promise).rejects.toThrow('auth/popup-closed-by-user');
    });

    it('does not throw unhandled assertion or clear newer popup if cancelled mid-idp-exchange', async () => {
      const cred1 = new UserCredentialImpl({
        user: testUser(auth, 'uid-1'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      const cred3 = new UserCredentialImpl({
        user: testUser(auth, 'uid-3'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });

      let resolveFirst!: (c: UserCredentialImpl) => void;
      let rejectSecond!: (e: Error) => void;
      vi.spyOn(eid, '_generateEventId')
        .mockReturnValueOnce('event-1')
        .mockReturnValueOnce('event-2')
        .mockReturnValueOnce('event-3');
      idpStubs._signIn
        .mockReturnValueOnce(
          new Promise<UserCredentialImpl>(resolve => {
            resolveFirst = resolve;
          })
        )
        .mockReturnValueOnce(
          new Promise<UserCredentialImpl>((_resolve, reject) => {
            rejectSecond = reject;
          })
        )
        .mockReturnValueOnce(Promise.resolve(cred3));

      const firstPromise = signInWithPopup(auth, provider, resolver);
      firstPromise.catch(() => {});
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: 'event-1',
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });

      // Start second popup while first _signIn is still in flight.
      const secondPromise = signInWithPopup(auth, provider, resolver);
      secondPromise.catch(() => {});
      await expect(firstPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await flushMicrotasks();

      // Late resolution of first _signIn must not crash or clear currentPopupAction for second.
      resolveFirst(cred1);
      await flushMicrotasks();

      // Start second _signIn, then start a third popup to cancel the second.
      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: 'event-2',
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      const thirdPromise = signInWithPopup(auth, provider, resolver);
      await expect(secondPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await flushMicrotasks();

      // Late rejection of second _signIn must also no-op cleanly.
      rejectSecond(_createError(auth, AuthErrorCode.NETWORK_REQUEST_FAILED));
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: 'event-3',
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      await expect(thirdPromise).resolves.toBe(cred3);
    });

    it('no-ops if _originValidation rejects after popup already settled', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(cred));

      let rejectOrigin!: (err: Error) => void;
      const resolverInternal =
        _getInstance<PopupRedirectResolverInternal>(resolver);
      vi.spyOn(resolverInternal, '_originValidation').mockReturnValue(
        new Promise<void>((_resolve, reject) => {
          rejectOrigin = reject;
        })
      );

      const promise = signInWithPopup(auth, provider, resolver);
      await flushMicrotasks();

      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      await expect(promise).resolves.toBe(cred);

      // Late origin validation rejection must not trigger an unhandled debugAssert error.
      rejectOrigin(_createError(auth, AuthErrorCode.INVALID_ORIGIN));
      await flushMicrotasks();
    });

    it('closes late-opened popup and skips polling if cancelled while _openPopup is pending', async () => {
      let resolveOpenPopup!: (popup: AuthPopup) => void;
      const lateWindow = { closed: false, close: vi.fn() };
      const latePopup = new AuthPopup(lateWindow as unknown as Window);
      const secondCred = new UserCredentialImpl({
        user: testUser(auth, 'uid-2'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      idpStubs._signIn.mockReturnValue(Promise.resolve(secondCred));

      const resolverInternal =
        _getInstance<PopupRedirectResolverInternal>(resolver);
      vi.spyOn(resolverInternal, '_openPopup')
        .mockReturnValueOnce(
          new Promise<AuthPopup>(resolve => {
            resolveOpenPopup = resolve;
          })
        )
        .mockReturnValueOnce(Promise.resolve(authPopup));

      const firstPromise = signInWithPopup(auth, provider, resolver);
      firstPromise.catch(() => {});
      await flushMicrotasks();

      // Cancel first operation while its _openPopup() is still pending.
      const secondPromise = signInWithPopup(auth, provider, resolver);
      await expect(firstPromise).rejects.toThrow(
        'auth/cancelled-popup-request'
      );
      await flushMicrotasks();

      // Now the first _openPopup() resolves; it must immediately close without starting a poll.
      resolveOpenPopup(latePopup);
      await flushMicrotasks();
      expect(lateWindow.close).toHaveBeenCalledTimes(1);

      // Complete second popup cleanly.
      eventManager.onEvent({
        ...BASE_AUTH_EVENT,
        eventId: MATCHING_EVENT_ID,
        type: AuthEventType.SIGN_IN_VIA_POPUP
      });
      await expect(secondPromise).resolves.toBe(secondCred);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores subsequent auth events and error events while signInWithPopup idp task is in flight', async () => {
      const cred = new UserCredentialImpl({
        user: testUser(auth, 'uid'),
        providerId: ProviderId.GOOGLE,
        operationType: OperationType.SIGN_IN
      });
      let resolveSignIn!: (c: UserCredentialImpl) => void;
      idpStubs._signIn.mockReturnValue(
        new Promise<UserCredentialImpl>(resolve => {
          resolveSignIn = resolve;
        })
      );

      const promise = signInWithPopup(auth, provider, resolver);
      await flushMicrotasks();

      expect(
        eventManager.onEvent({
          ...BASE_AUTH_EVENT,
          eventId: MATCHING_EVENT_ID,
          sessionId: 'session-1',
          type: AuthEventType.SIGN_IN_VIA_POPUP
        })
      ).toBe(true);
      expect(idpStubs._signIn).toHaveBeenCalledTimes(1);

      // A second event (different sessionId) or error event while _signIn is in flight is ignored.
      expect(
        eventManager.onEvent({
          ...BASE_AUTH_EVENT,
          eventId: MATCHING_EVENT_ID,
          sessionId: 'session-2',
          type: AuthEventType.SIGN_IN_VIA_POPUP
        })
      ).toBe(false);
      expect(
        eventManager.onEvent({
          ...BASE_AUTH_EVENT,
          eventId: MATCHING_EVENT_ID,
          sessionId: 'session-3',
          type: AuthEventType.SIGN_IN_VIA_POPUP,
          error: {
            code: 'auth/internal-error',
            message: '',
            name: ''
          }
        })
      ).toBe(false);
      expect(idpStubs._signIn).toHaveBeenCalledTimes(1);

      resolveSignIn(cred);
      await expect(promise).resolves.toBe(cred);
    });
  });
});
