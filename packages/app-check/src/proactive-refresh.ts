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
  // Wall-clock time the pending timer should fire. Timers don't count time
  // the device slept, so after wake this can be in the past or drifted.
  private dueAt: number | null = null;
  constructor(
    private readonly operation: () => Promise<unknown>,
    private readonly retryPolicy: (error: unknown) => boolean,
    private readonly getWaitDuration: (nextErrorWait?: number) => number,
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
    this.dueAt = null;
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Whether the pending timer should already have fired by wall-clock time,
   * for example because the device slept. False while the operation runs.
   */
  isOverdue(): boolean {
    return (
      this.timeoutId !== null && this.dueAt !== null && Date.now() >= this.dueAt
    );
  }

  /**
   * If a timer is currently pending (not while an operation is in flight),
   * cancels it and reschedules from `getWaitDuration()`, resetting error
   * backoff. Used when a new valid token arrives while the refresher is
   * sleeping on a stale schedule or retry timer.
   */
  reschedule(): void {
    if (!this.running || this.timeoutId === null) {
      return;
    }
    clearTimeout(this.timeoutId);
    this.timeoutId = null;
    this.dueAt = null;
    this.schedule(true, this.generation);
  }

  /**
   * Reconciles a pending timer against wall-clock time (fixing timer drift
   * after full or partial OS sleep) and an optional minimum due time (for
   * example a server throttle window). Unlike start(), keeps the error
   * backoff, so if an overdue run fails the next wait still doubles. No-op
   * while stopped or while an operation is actively running.
   */
  syncTimer(minDueAt?: number): void {
    if (!this.running || this.timeoutId === null || this.dueAt === null) {
      return;
    }
    if (minDueAt !== undefined && minDueAt > this.dueAt) {
      this.dueAt = minDueAt;
    }
    clearTimeout(this.timeoutId);
    const remaining = this.dueAt - Date.now();
    if (remaining <= 0) {
      this.timeoutId = null;
      this.dueAt = null;
      void this.run(this.generation);
      return;
    }
    const runGeneration = this.generation;
    this.timeoutId = setTimeout(() => {
      this.timeoutId = null;
      this.dueAt = null;
      void this.run(runGeneration);
    }, remaining);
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
    this.dueAt = Date.now() + waitDuration;
    this.timeoutId = setTimeout(() => {
      this.timeoutId = null;
      this.dueAt = null;
      void this.run(runGeneration);
    }, waitDuration);
  }

  private async run(runGeneration: number): Promise<void> {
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
      return Math.max(
        currentErrorWaitInterval,
        this.getWaitDuration(currentErrorWaitInterval)
      );
    }
  }
}
