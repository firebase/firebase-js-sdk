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

/**
 * Port from auth proactiverefresh.js
 *
 */
// TODO: move it to @firebase/util?
// TODO: allow to config whether refresh should happen in the background
export class Refresher {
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
    this.schedule(true, this.generation);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private isCurrentRun(runGeneration: number): boolean {
    return this.running && runGeneration === this.generation;
  }

  private schedule(hasSucceeded: boolean, runGeneration: number): void {
    if (!this.isCurrentRun(runGeneration)) {
      return;
    }
    const waitDuration = this.getNextRun(hasSucceeded);
    if (!this.isCurrentRun(runGeneration)) {
      return;
    }
    this.timeoutId = setTimeout(async () => {
      this.timeoutId = null;
      if (!this.isCurrentRun(runGeneration)) {
        return;
      }
      try {
        await this.operation();
        this.schedule(true, runGeneration);
      } catch (error) {
        if (!this.isCurrentRun(runGeneration)) {
          return;
        }
        if (this.retryPolicy(error)) {
          this.schedule(false, runGeneration);
        } else if (runGeneration === this.generation) {
          this.stop();
        }
      }
    }, waitDuration);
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
