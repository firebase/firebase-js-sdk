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
import { _getHttpStatus } from '../../api';
import { UserInternal } from '../../model/user';
import { AuthErrorCode } from '../errors';
import { _isUserInvalidated } from './invalidation';

// Refresh the token five minutes before expiration
export const enum Duration {
  OFFSET = 5 * 1000 * 60,
  RETRY_BACKOFF_MIN = 30 * 1000,
  RETRY_BACKOFF_MAX = 16 * 60 * 1000
}

export class ProactiveRefresh {
  private isRunning = false;

  // Node timers and browser timers return fundamentally different types.
  // We don't actually care what the value is but TS won't accept unknown and
  // we can't cast properly in both environments.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private timerId: any | null = null;
  private errorBackoff = Duration.RETRY_BACKOFF_MIN;
  private runId = 0;

  constructor(private readonly user: UserInternal) {}

  _start(): void {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;
    this.runId++;
    this.schedule(this.runId);
  }

  _stop(): void {
    if (!this.isRunning) {
      return;
    }

    this.isRunning = false;
    this.runId++;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private getInterval(wasError: boolean): number {
    if (wasError) {
      const interval = this.errorBackoff;
      this.errorBackoff = Math.min(
        this.errorBackoff * 2,
        Duration.RETRY_BACKOFF_MAX
      );
      return interval;
    } else {
      // Reset the error backoff
      this.errorBackoff = Duration.RETRY_BACKOFF_MIN;
      const expTime = this.user.stsTokenManager.expirationTime ?? 0;
      const interval = expTime - Date.now() - Duration.OFFSET;

      return Math.max(0, interval);
    }
  }

  private schedule(runId: number, wasError = false): void {
    if (!this.isRunning || runId !== this.runId) {
      // Just in case...
      return;
    }

    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }

    const interval = this.getInterval(wasError);
    this.timerId = setTimeout(async () => {
      this.timerId = null;
      await this.iteration(runId);
    }, interval);
  }

  private isRetryableError(error: unknown): boolean {
    if (_isUserInvalidated(error)) {
      return false;
    }

    const code = (error as FirebaseError)?.code;
    if (
      code === `auth/${AuthErrorCode.NETWORK_REQUEST_FAILED}` ||
      code === `auth/${AuthErrorCode.TOO_MANY_ATTEMPTS_TRY_LATER}` ||
      code === `auth/${AuthErrorCode.QUOTA_EXCEEDED}` ||
      code === 'auth/try-again-later'
    ) {
      return true;
    }

    const httpStatus = _getHttpStatus(error);
    return (
      httpStatus !== undefined &&
      (httpStatus === 429 || (httpStatus >= 500 && httpStatus < 600))
    );
  }

  private async iteration(runId: number): Promise<void> {
    if (!this.isRunning || runId !== this.runId) {
      return;
    }

    try {
      // An expired token is refreshed anyway, so don't force it, which lets
      // this share a refresh that is already in flight.
      await this.user.getIdToken(!this.user.stsTokenManager.isExpired);
    } catch (e) {
      if (!this.isRunning || runId !== this.runId) {
        return;
      }

      if (this.isRetryableError(e)) {
        this.schedule(runId, /* wasError */ true);
      } else {
        this._stop();
      }

      return;
    }

    this.schedule(runId);
  }
}
