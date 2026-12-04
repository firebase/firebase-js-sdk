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
import { Refresher } from './proactive-refresh';

describe('proactive refresh', () => {
  it('throws if lowerbound is greater than the upperbound', () => {
    expect(
      () =>
        new Refresher(
          () => Promise.resolve(),
          () => false,
          () => 0,
          100,
          99
        )
    ).toThrow(/Proactive refresh lower bound greater than upper bound!/);
  });

  it('runs operation after wait', async () => {
    vi.useFakeTimers();
    const operations = [new Deferred(), new Deferred(), new Deferred()];
    let counter = 0;
    const waitTime = 10;
    const refresher = new Refresher(
      () => {
        const operation = operations[counter++];
        operation.resolve();
        return operation.promise;
      },
      () => false,
      () => waitTime,
      1,
      100
    );

    expect(refresher.isRunning()).toBe(false);
    refresher.start();
    expect(refresher.isRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(waitTime);
    await expect(operations[0].promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(waitTime);
    await expect(operations[1].promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(waitTime);
    await expect(operations[2].promise).resolves.toBeUndefined();

    refresher.stop();
  });

  it('retries on retriable errors', async () => {
    const waitTime = 10;
    let counter = 0;
    const successOperation = new Deferred();
    const refresher = new Refresher(
      () => {
        if (counter++ === 0) {
          return Promise.reject('Error but retriable');
        } else {
          successOperation.resolve();
          return successOperation.promise;
        }
      },
      error => (error as string).includes('Error but retriable'),
      nextErrorWait => nextErrorWait ?? waitTime,
      1,
      100
    );

    refresher.start();

    await expect(successOperation.promise).resolves.toBeUndefined();
    expect(refresher.isRunning()).toBe(true);
    refresher.stop();
  });

  it('does not retry and stop refreshing on non-retriable errors', async () => {
    vi.useFakeTimers();
    const waitTime = 10;
    const operation = vi.fn(() => Promise.reject('non-retriable'));
    const refresher = new Refresher(
      operation,
      error => (error as string).includes('Error but retriable'),
      () => waitTime,
      1,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(waitTime);
    expect(refresher.isRunning()).toBe(false);
    expect(operation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(refresher.isRunning()).toBe(false);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('backs off exponentially when retrying', async () => {
    vi.useFakeTimers({ now: 0 });
    const minWaitTime = 10;
    const maxWaitTime = 100;
    const operation = vi.fn(() => Promise.reject('Error but retriable'));
    const refresher = new Refresher(
      operation,
      error => (error as string).includes('Error but retriable'),
      nextErrorWait => nextErrorWait ?? minWaitTime,
      minWaitTime,
      maxWaitTime
    );

    refresher.start();

    // First run after initial wait (10 ms) fails -> next wait 10 ms.
    await vi.advanceTimersByTimeAsync(minWaitTime);
    expect(operation).toHaveBeenCalledTimes(1);

    // Retry 1 after 10 ms fails -> next wait doubles to 20 ms.
    await vi.advanceTimersByTimeAsync(minWaitTime - 1);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(2);

    // Retry 2 after 20 ms fails -> next wait doubles to 40 ms.
    await vi.advanceTimersByTimeAsync(minWaitTime * 2 - 1);
    expect(operation).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(3);

    // Retry 3 after 40 ms.
    await vi.advanceTimersByTimeAsync(minWaitTime * 4 - 1);
    expect(operation).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(4);

    refresher.stop();
  });

  it('lets getWaitDuration(nextErrorWait) extend error waits without shortening backoff', async () => {
    vi.useFakeTimers({ now: 0 });
    let overrideWait = 0;
    const operation = vi.fn(() => Promise.reject(new Error('retry')));
    const refresher = new Refresher(
      operation,
      () => true,
      nextErrorWait => (nextErrorWait !== undefined ? overrideWait : 0),
      10,
      100
    );

    // Returning a smaller number (0) must NOT shorten backoff below 10 ms.
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(2);

    // Returning a larger number (500 ms, e.g. server throttle) extends the wait.
    overrideWait = 500;
    await vi.advanceTimersByTimeAsync(19);
    expect(operation).toHaveBeenCalledTimes(2);
    // Still waiting on the 20 ms retry from call 2 before override applies to call 3.
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(499);
    expect(operation).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(4);

    refresher.stop();
  });

  it('can be stopped during wait', async () => {
    vi.useFakeTimers();
    const waitTime = 10;
    const operation = new Deferred();
    const refresher = new Refresher(
      () => {
        operation.resolve();
        return operation.promise;
      },
      _error => false,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(0.5 * waitTime);
    refresher.stop();
    await vi.advanceTimersByTimeAsync(waitTime);

    operation.reject('not resolved');
    await expect(operation.promise).rejects.toBe('not resolved');
    expect(refresher.isRunning()).toBe(false);
  });

  it('can be restarted after being stopped', async () => {
    vi.useFakeTimers();
    const waitTime = 10;
    const operation = new Deferred();
    const operationAfterRestart = new Deferred();
    const refresher = new Refresher(
      () => {
        operation.resolve();
        operationAfterRestart.resolve();
        return operation.promise;
      },
      _error => false,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(0.5 * waitTime);
    refresher.stop();
    await vi.advanceTimersByTimeAsync(waitTime);

    operation.reject('not resolved');
    await expect(operation.promise).rejects.toBe('not resolved');
    expect(refresher.isRunning()).toBe(false);

    refresher.start();
    await vi.advanceTimersByTimeAsync(waitTime);
    await expect(operationAfterRestart.promise).resolves.toBeUndefined();

    refresher.stop();
  });

  it('does not restart when stopped during wait even if retryPolicy returns true', async () => {
    vi.useFakeTimers();
    const waitTime = 100;
    const operation = vi.fn().mockResolvedValue(undefined);
    const retryPolicy = vi.fn().mockReturnValue(true);
    const refresher = new Refresher(
      operation,
      retryPolicy,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(50);
    refresher.stop();

    await vi.advanceTimersByTimeAsync(1000);
    expect(refresher.isRunning()).toBe(false);
    expect(retryPolicy).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });

  it('does not restart when stopped while an in-flight operation settles with rejection', async () => {
    vi.useFakeTimers();
    const waitTime = 100;
    const inFlight = new Deferred<void>();
    const operation = vi.fn().mockReturnValue(inFlight.promise);
    const retryPolicy = vi.fn().mockReturnValue(true);
    const refresher = new Refresher(
      operation,
      retryPolicy,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(waitTime);
    expect(operation).toHaveBeenCalledTimes(1);

    refresher.stop();
    expect(refresher.isRunning()).toBe(false);

    inFlight.reject(new Error('network error'));
    await expect(inFlight.promise).rejects.toThrow('network error');

    await vi.advanceTimersByTimeAsync(1000);
    expect(refresher.isRunning()).toBe(false);
    expect(retryPolicy).not.toHaveBeenCalled();
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('does not restart when stopped while an in-flight operation resolves', async () => {
    vi.useFakeTimers();
    const waitTime = 100;
    const inFlight = new Deferred<void>();
    const operation = vi.fn().mockReturnValue(inFlight.promise);
    const retryPolicy = vi.fn().mockReturnValue(true);
    const refresher = new Refresher(
      operation,
      retryPolicy,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(waitTime);
    expect(operation).toHaveBeenCalledTimes(1);

    refresher.stop();
    inFlight.resolve();
    await inFlight.promise;

    await vi.advanceTimersByTimeAsync(1000);
    expect(refresher.isRunning()).toBe(false);
    expect(retryPolicy).not.toHaveBeenCalled();
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('ignores stale in-flight settlement after stop() and start()', async () => {
    vi.useFakeTimers();
    const waitTime = 100;
    const firstOp = new Deferred<void>();
    const secondOp = new Deferred<void>();
    const operation = vi
      .fn()
      .mockReturnValueOnce(firstOp.promise)
      .mockReturnValueOnce(secondOp.promise)
      .mockResolvedValue(undefined);
    const retryPolicy = vi.fn().mockReturnValue(true);
    const refresher = new Refresher(
      operation,
      retryPolicy,
      () => waitTime,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(waitTime);
    expect(operation).toHaveBeenCalledTimes(1);

    refresher.stop();
    refresher.start();
    // Stale first operation fails while the restarted refresher is waiting.
    firstOp.reject(new Error('stale error'));
    await expect(firstOp.promise).rejects.toThrow('stale error');

    // Should not trigger an immediate retry before the restarted wait elapses.
    await vi.advanceTimersByTimeAsync(waitTime - 1);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(retryPolicy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(2);
    secondOp.resolve();
    await secondOp.promise;

    refresher.stop();
  });

  it('reschedule() replaces a sleeping timer and resets backoff without disturbing an in-flight run', async () => {
    vi.useFakeTimers({ now: 0 });
    let nextNormalWait = 0;
    let shouldFail = true;
    const inFlight = new Deferred<void>();
    let holdNextRun = false;
    const operation = vi.fn(() => {
      if (holdNextRun) {
        return inFlight.promise;
      }
      return shouldFail ? Promise.reject(new Error('fail')) : Promise.resolve();
    });
    const refresher = new Refresher(
      operation,
      () => true,
      nextErrorWait => nextErrorWait ?? nextNormalWait,
      10,
      100
    );

    // No-op while stopped.
    refresher.reschedule();
    expect(refresher.isRunning()).toBe(false);

    // Fail once -> nextErrorWaitInterval doubled to 20 ms; sleeping on 10 ms retry.
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(operation).toHaveBeenCalledTimes(1);

    // Reschedule while sleeping with a 1000 ms normal wait: 10 ms retry is cancelled.
    nextNormalWait = 1000;
    refresher.reschedule();
    await vi.advanceTimersByTimeAsync(500);
    expect(operation).toHaveBeenCalledTimes(1);

    // Fires at 1000 ms and starts holding an in-flight operation.
    holdNextRun = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(operation).toHaveBeenCalledTimes(2);

    // Reschedule while operation is actively running (timeoutId === null) is a no-op.
    nextNormalWait = 50;
    refresher.reschedule();
    await vi.advanceTimersByTimeAsync(500);
    expect(operation).toHaveBeenCalledTimes(2);

    // First run after reschedule() rejects: retry wait must be lowerBound (10 ms),
    // not the pre-reschedule doubled interval (20 ms).
    holdNextRun = false;
    shouldFail = false;
    inFlight.reject(new Error('post-reschedule fail'));
    await vi.advanceTimersByTimeAsync(9);
    expect(operation).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(3);

    refresher.stop();
  });

  it('syncTimer() runs an overdue operation without resetting the backoff', async () => {
    vi.useFakeTimers({ now: 0 });
    const operation = vi.fn().mockRejectedValue(new Error('down'));
    const refresher = new Refresher(
      operation,
      () => true,
      () => 0,
      10,
      1000
    );
    refresher.start();
    await vi.advanceTimersByTimeAsync(0); // fails; next wait 10
    await vi.advanceTimersByTimeAsync(10); // fails; next wait 20
    expect(operation).toHaveBeenCalledTimes(2);

    // Not overdue yet: re-arms for remaining time without firing now.
    refresher.syncTimer();
    await vi.advanceTimersByTimeAsync(0);
    expect(operation).toHaveBeenCalledTimes(2);

    // Sleep past the pending 20 ms timer, then reconcile.
    vi.setSystemTime(Date.now() + 1000);
    refresher.syncTimer();
    await vi.advanceTimersByTimeAsync(0);
    expect(operation).toHaveBeenCalledTimes(3);
    // The backoff kept doubling: the next wait is 40, not 10.
    await vi.advanceTimersByTimeAsync(39);
    expect(operation).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(4);
    refresher.stop();
  });

  it('syncTimer() re-arms drifted timers after partial sleep and honors minDueAt without shortening', async () => {
    vi.useFakeTimers({ now: 0 });
    const operation = vi.fn().mockResolvedValue(undefined);
    const refresher = new Refresher(
      operation,
      () => true,
      () => 35 * 60 * 1000,
      10,
      1000
    );
    refresher.start();
    await vi.advanceTimersByTimeAsync(60 * 1000); // t = 1m; 34m left on timer

    // Partial sleep of 30m: wall clock is t = 31m, timer would fire at 65m.
    vi.setSystemTime(Date.now() + 30 * 60 * 1000);
    refresher.syncTimer();
    // Re-armed for the remaining 4m (t = 35m).
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000 - 1);
    expect(operation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(1);

    // Now sleeping for another 35m (dueAt = now + 35m).
    // Passing an earlier minDueAt (now + 5m) does not shorten dueAt.
    refresher.syncTimer(Date.now() + 5 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(operation).toHaveBeenCalledTimes(1);

    // Passing a later minDueAt (now + 60m) pushes out the pending timer.
    const pushOut = Date.now() + 60 * 60 * 1000;
    refresher.syncTimer(pushOut);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1);
    expect(operation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(operation).toHaveBeenCalledTimes(2);

    refresher.stop();
  });

  it('passes isCurrent() to operation and flips it false after stop() or start()', async () => {
    vi.useFakeTimers({ now: 0 });
    const checks: Array<() => boolean> = [];
    const deferreds = [new Deferred<void>(), new Deferred<void>()];
    const refresher = new Refresher(
      isCurrent => {
        const idx = checks.length;
        checks.push(isCurrent);
        return deferreds[idx].promise;
      },
      () => true,
      () => 0,
      10,
      100
    );

    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(1);
    expect(checks[0]()).toBe(true);

    // Restarting flips generation 1's isCurrent() to false while gen 2 is true.
    refresher.start();
    expect(checks[0]()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(2);
    expect(checks[1]()).toBe(true);

    // Stopping flips generation 2's isCurrent() to false.
    refresher.stop();
    expect(checks[1]()).toBe(false);
    deferreds[0].resolve();
    deferreds[1].resolve();
  });
});
