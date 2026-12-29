/**
 * @license
 * Copyright 2020 Google LLC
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

import { FirebaseError } from '@firebase/util';

import {
  AuthEvent,
  AuthEventConsumer,
  AuthEventType,
  EventManager,
  PopupRedirectResolverInternal
} from '../../model/popup_redirect';
import { UserInternal, UserCredentialInternal } from '../../model/user';
import { AuthErrorCode } from '../errors';
import { _fail } from '../util/assert';
import {
  _link,
  _reauth,
  _signIn,
  IdpTask,
  IdpTaskParams
} from '../strategies/idp';
import { AuthInternal } from '../../model/auth';

interface PendingPromise {
  resolve: (cred: UserCredentialInternal | null) => void;
  reject: (error: Error) => void;
}

/**
 * Popup event manager. Handles the popup's entire lifecycle; listens to auth
 * events
 */
export abstract class AbstractPopupRedirectOperation implements AuthEventConsumer {
  private pendingPromise: PendingPromise | null = null;
  private eventManager: EventManager | null = null;
  private isProcessingEvent = false;
  readonly filter: AuthEventType[];

  abstract eventId: string | null;

  constructor(
    protected readonly auth: AuthInternal,
    filter: AuthEventType | AuthEventType[],
    protected readonly resolver: PopupRedirectResolverInternal,
    protected user?: UserInternal,
    protected readonly bypassAuthState = false
  ) {
    this.filter = Array.isArray(filter) ? filter : [filter];
  }

  abstract onExecution(): Promise<void>;

  execute(): Promise<UserCredentialInternal | null> {
    return new Promise<UserCredentialInternal | null>(
      async (resolve, reject) => {
        this.pendingPromise = { resolve, reject };

        try {
          this.eventManager = await this.resolver._initialize(this.auth);
          if (!this.pendingPromise) {
            return;
          }
          await this.onExecution();
          if (!this.pendingPromise) {
            return;
          }
          this.eventManager.registerConsumer(this);
        } catch (e) {
          this.reject(e as Error);
        }
      }
    );
  }

  async onAuthEvent(event: AuthEvent): Promise<void> {
    if (!this.pendingPromise || this.isProcessingEvent) {
      return;
    }
    this.isProcessingEvent = true;
    this.unregisterConsumer();

    const { urlResponse, sessionId, postBody, tenantId, error, type } = event;
    if (error) {
      this.reject(error);
      return;
    }

    const params: IdpTaskParams = {
      auth: this.auth,
      requestUri: urlResponse!,
      sessionId: sessionId!,
      tenantId: tenantId || undefined,
      postBody: postBody || undefined,
      user: this.user,
      bypassAuthState: this.bypassAuthState
    };

    let cred: UserCredentialInternal;
    try {
      cred = await this.getIdpTask(type)(params);
    } catch (e) {
      this.reject(e as Error);
      return;
    }
    this.resolve(cred);
  }

  onError(error: FirebaseError): void {
    if (this.isProcessingEvent) {
      return;
    }
    this.reject(error);
  }

  private getIdpTask(type: AuthEventType): IdpTask {
    switch (type) {
      case AuthEventType.SIGN_IN_VIA_POPUP:
      case AuthEventType.SIGN_IN_VIA_REDIRECT:
        return _signIn;
      case AuthEventType.LINK_VIA_POPUP:
      case AuthEventType.LINK_VIA_REDIRECT:
        return _link;
      case AuthEventType.REAUTH_VIA_POPUP:
      case AuthEventType.REAUTH_VIA_REDIRECT:
        return _reauth;
      default:
        _fail(this.auth, AuthErrorCode.INTERNAL_ERROR);
    }
  }

  protected resolve(cred: UserCredentialInternal | null): void {
    if (!this.pendingPromise) {
      return;
    }
    const { resolve } = this.pendingPromise;
    this.pendingPromise = null;
    resolve(cred);
    this.unregisterAndCleanUp();
  }

  protected reject(error: Error): void {
    if (!this.pendingPromise) {
      return;
    }
    const { reject } = this.pendingPromise;
    this.pendingPromise = null;
    reject(error);
    this.unregisterAndCleanUp();
  }

  private unregisterConsumer(): void {
    if (this.eventManager) {
      this.eventManager.unregisterConsumer(this);
      this.eventManager = null;
    }
  }

  private unregisterAndCleanUp(): void {
    this.unregisterConsumer();

    this.pendingPromise = null;
    this.cleanUp();
  }

  abstract cleanUp(): void;
}
