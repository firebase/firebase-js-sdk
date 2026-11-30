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

import { Deferred } from '@firebase/util';

/**
 * Port from auth proactiverefresh.js
 *
 */
// TODO: move it to @firebase/util?
// TODO: allow to config whether refresh should happen in the background
export class Refresher {
  private pending: Deferred<unknown> | null = null;
  private nextErrorWaitInterval: number;
  private generation = 0;
  private running = false;
  private timeoutId: ReturnType<typeof setTimeout> | null = null;
  constructor(
    private readonly operation: () => Promise<unknown>,
    private readonly retryPolicy: (error: unknown) => boolean,
    private readonly getWaitDuration: () => number,
    private readonly lowerBound: number,
    private readonly upperBound: number
  ) {
    this.nextErrorWaitInterval = lowerBound;

    if (lowerBound > upperBound) {
      throw new Error(
        'Proactive refresh lower bound greater than upper bound!'
      );
    }
  }

  start(): void {
    this.stop();
    this.nextErrorWaitInterval = this.lowerBound;
    this.running = true;
    const runGeneration = this.generation;
    this.process(true, runGeneration).catch(() => {
      /* we don't care about the result */
    });
  }

  stop(): void {
    this.running = false;
    this.generation++;
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    if (this.pending) {
      this.pending.reject('cancelled');
      this.pending = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private isCurrentRun(runGeneration: number): boolean {
    return this.running && runGeneration === this.generation;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>(resolve => {
      this.timeoutId = setTimeout(() => {
        this.timeoutId = null;
        resolve();
      }, ms);
    });
  }

  private async process(
    hasSucceeded: boolean,
    runGeneration: number
  ): Promise<void> {
    if (!this.isCurrentRun(runGeneration)) {
      return;
    }
    const pending = new Deferred<unknown>();
    pending.promise.catch(_e => {
      /* ignore */
    });
    this.pending = pending;

    try {
      const waitDuration = this.getNextRun(hasSucceeded);
      if (!this.isCurrentRun(runGeneration)) {
        return;
      }
      await Promise.race([this.sleep(waitDuration), pending.promise]);
      if (!this.isCurrentRun(runGeneration)) {
        return;
      }

      await Promise.race([this.operation(), pending.promise]);
      if (!this.isCurrentRun(runGeneration)) {
        return;
      }

      this.process(true, runGeneration).catch(() => {
        /* we don't care about the result */
      });
    } catch (error) {
      if (!this.isCurrentRun(runGeneration)) {
        return;
      }
      if (this.retryPolicy(error) && this.isCurrentRun(runGeneration)) {
        this.process(false, runGeneration).catch(() => {
          /* we don't care about the result */
        });
      } else if (runGeneration === this.generation) {
        this.stop();
      }
    } finally {
      pending.resolve();
    }
  }

  private getNextRun(hasSucceeded: boolean): number {
    if (hasSucceeded) {
      // If last operation succeeded, reset next error wait interval and return
      // the default wait duration.
      this.nextErrorWaitInterval = this.lowerBound;
      // Return typical wait duration interval after a successful operation.
      return this.getWaitDuration();
    } else {
      // Get next error wait interval.
      const currentErrorWaitInterval = this.nextErrorWaitInterval;
      // Double interval for next consecutive error.
      this.nextErrorWaitInterval *= 2;
      // Make sure next wait interval does not exceed the maximum upper bound.
      if (this.nextErrorWaitInterval > this.upperBound) {
        this.nextErrorWaitInterval = this.upperBound;
      }
      return currentErrorWaitInterval;
    }
  }
}
