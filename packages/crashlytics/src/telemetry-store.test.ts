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

import {
  LIMIT_LOG_BODY,
  TelemetryStore,
  RootTelemetryQueue
} from './telemetry-store';
import { ReadableSpan } from '@opentelemetry/sdk-trace';
import { ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { SeverityNumber } from '@opentelemetry/api';
import { JsonLogsSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { CRASHLYTICS_TYPE } from './constants';

/**
 * Factory class to generate mock OpenTelemetry spans and log records for testing.
 * Scopes state (like span ID counters) locally to the instance to ensure test isolation.
 */
class MockEventFactory {
  /** Counter used to generate unique, auto-incrementing span IDs. */
  private _spanIdCounter = 0;

  /**
   * Creates a mock OpenTelemetry parent/root span.
   *
   * @param traceId - The trace ID the span belongs to.
   * @param spanId - Optional custom span ID. If omitted, an auto-incrementing ID is generated.
   */
  createRootSpan(traceId: string, spanId?: string): ReadableSpan {
    const id = spanId ?? `span-${++this._spanIdCounter}`;
    return {
      spanContext: () => ({ traceId, spanId: id }),
      parentSpanContext: undefined
    } as unknown as ReadableSpan;
  }

  /**
   * Creates a mock OpenTelemetry child span.
   *
   * @param traceId - The trace ID the span belongs to.
   * @param spanId - Optional custom span ID. If omitted, an auto-incrementing ID is generated.
   */
  createChildSpan(traceId: string, spanId?: string): ReadableSpan {
    const id = spanId ?? `span-${++this._spanIdCounter}`;
    return {
      spanContext: () => ({ traceId, spanId: id }),
      parentSpanContext: { traceId, spanId: 'parent-span-id' }
    } as unknown as ReadableSpan;
  }

  /**
   * Creates a mock OpenTelemetry root/standalone log record.
   */
  createRootLog(): ReadWriteLogRecord {
    return {
      spanContext: undefined
    } as unknown as ReadWriteLogRecord;
  }

  /**
   * Creates a mock OpenTelemetry child log record.
   *
   * @param traceId - The trace ID the log record is associated with.
   */
  createChildLog(traceId: string): ReadWriteLogRecord {
    return {
      spanContext: { traceId }
    } as unknown as ReadWriteLogRecord;
  }
}

describe('TelemetryStore', () => {
  /**
   * Helper used to initialize a new TelemetryStore instance with specified capacity limits for testing.
   */
  function setupState({ bufferLimit = 1, queueLimit = 1 } = {}): {
    store: TelemetryStore;
    factory: MockEventFactory;
  } {
    const store = new TelemetryStore(bufferLimit, queueLimit);
    const factory = new MockEventFactory();
    return { store, factory };
  }

  describe('Event is added but not made exportable; buffer size < limit and queue size < limit', () => {
    it('should add root span with children but not be exportable', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 1 });

      const expectedRootSpan = factory.createRootSpan('trace-1');
      const expectedChildSpan = factory.createChildSpan('trace-1');
      const expectedChildLog = factory.createChildLog('trace-1');

      store.add(expectedRootSpan);
      store.add(expectedChildSpan);
      store.add(expectedChildLog);

      expect(store.getSpansToExport()).toHaveLength(0);
      expect(store.getLogsToExport()).toHaveLength(0);
      expect(store.totalTelemetryCount).toBe(3);
    });
  });

  describe('Event is added and made exportable; buffer size < limit and queue size < limit', () => {
    it('should create an exportable root span with children successfully', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 1 });

      const expectedRootSpan = factory.createRootSpan('trace-1');
      const expectedChildSpan = factory.createChildSpan('trace-1');
      const expectedChildLog = factory.createChildLog('trace-1');

      store.add(expectedRootSpan);
      store.add(expectedChildSpan);
      store.add(expectedChildLog);
      store.update(expectedRootSpan);

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([expectedRootSpan, expectedChildSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(2);
      expect(store.getLogsToExport()).toEqual(
        expect.arrayContaining([expectedChildLog])
      );
      expect(store.getLogsToExport()).toHaveLength(1);
      expect(store.totalTelemetryCount).toBe(3);
    });

    it('should create an exportable root log successfully', () => {
      const { store, factory } = setupState({ bufferLimit: 1, queueLimit: 1 });

      const expectedRootLog = factory.createRootLog();

      store.add(expectedRootLog);

      expect(store.getLogsToExport()).toEqual(
        expect.arrayContaining([expectedRootLog])
      );
      expect(store.getLogsToExport()).toHaveLength(1);
      expect(store.totalTelemetryCount).toBe(1);
    });
  });

  describe('Event is added and made exportable after evicting the oldest root and all associated spans/logs', () => {
    it('should create an exportable root span and evict oldest root id if queue size == limit and buffer size < limit', () => {
      const { store, factory } = setupState({ bufferLimit: 4, queueLimit: 1 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildSpan = factory.createChildSpan('trace-1');
      const existingChildLog = factory.createChildLog('trace-1');
      const expectedRootSpan = factory.createRootSpan('trace-2');

      store.add(existingRootSpan);
      store.add(existingChildSpan);
      store.add(existingChildLog);
      store.update(existingRootSpan);

      store.add(expectedRootSpan);
      store.update(expectedRootSpan);

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([expectedRootSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(1);
      expect(store.getLogsToExport()).toHaveLength(0);
      expect(store.totalTelemetryCount).toBe(1);
    });

    it('should create an exportable root log and evict oldest root id if queue size == limit and buffer size < limit', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 2 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildSpan = factory.createChildSpan('trace-1');
      const existingChildLog = factory.createChildLog('trace-1');
      const expectedRootLog = factory.createRootLog();

      store.add(existingRootSpan);
      store.add(existingChildSpan);
      store.add(existingChildLog);
      store.update(existingRootSpan);

      store.add(expectedRootLog);

      expect(store.getSpansToExport()).toHaveLength(0);
      expect(store.getLogsToExport()).toEqual(
        expect.arrayContaining([expectedRootLog])
      );
      expect(store.getLogsToExport()).toHaveLength(1);
      expect(store.totalTelemetryCount).toBe(1);
    });

    it('should create an exportable event and evict oldest root id if queue size < limit and buffer size == limit', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 2 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildSpan = factory.createChildSpan('trace-1');
      const existingChildLog = factory.createChildLog('trace-1');

      store.add(existingRootSpan);
      store.add(existingChildSpan);
      store.add(existingChildLog);
      store.update(existingRootSpan);

      const expectedRootSpan = factory.createRootSpan('trace-2');
      store.add(expectedRootSpan);
      store.update(expectedRootSpan);

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([expectedRootSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(1);
      expect(store.getLogsToExport()).toHaveLength(0);
      expect(store.totalTelemetryCount).toBe(1);
    });
  });

  describe('Event is not added', () => {
    it('should not add any additional event and export limit log if queue size == 0 and buffer size == limit', () => {
      const { store, factory } = setupState({ bufferLimit: 0, queueLimit: 2 });

      const ignoredRootLog = factory.createRootLog();

      store.add(ignoredRootLog);

      const exportedLogs = store.getLogsToExport();
      expect(exportedLogs).toHaveLength(1);
      expect(exportedLogs[0]).toMatchObject({
        severityNumber: SeverityNumber.INFO,
        body: LIMIT_LOG_BODY,
        attributes: {}
      });
      expect(store.totalTelemetryCount).toBe(0);
    });

    it('should export a complete limit log that borrows the resource, scope and session id of the first dropped event', () => {
      const { store, factory } = setupState({ bufferLimit: 1, queueLimit: 2 });
      const resource = resourceFromAttributes({ 'service.name': 'test' });
      const instrumentationScope = { name: 'test-scope' };

      // An active root span fills the buffer while the export queue is still empty.
      store.add(factory.createRootSpan('trace-1'));
      const droppedLog = {
        ...factory.createChildLog('trace-1'),
        resource,
        instrumentationScope,
        attributes: { 'session.id': 'session-1', 'other.attribute': 'value' }
      } as unknown as ReadWriteLogRecord;
      store.add(droppedLog);
      store.add({
        ...factory.createChildLog('trace-1'),
        resource: resourceFromAttributes({ 'service.name': 'other' }),
        attributes: { 'session.id': 'session-2' }
      } as unknown as ReadWriteLogRecord);

      const [limitLog] = store.getLogsToExport();
      expect(limitLog).toMatchObject({
        severityNumber: SeverityNumber.INFO,
        severityText: 'INFO',
        body: LIMIT_LOG_BODY,
        attributes: { 'session.id': 'session-1' },
        droppedAttributesCount: 0
      });
      expect(limitLog.resource).toBe(resource);
      expect(limitLog.instrumentationScope).toBe(instrumentationScope);
      expect(limitLog.hrTime).toEqual([expect.any(Number), expect.any(Number)]);
      expect(limitLog.hrTimeObserved).toEqual(limitLog.hrTime);
      expect(() =>
        JsonLogsSerializer.serializeRequest([limitLog])
      ).not.toThrow();
    });

    it('should fall back to default resource and scope when the dropped event lacks them', () => {
      const { store, factory } = setupState({ bufferLimit: 0, queueLimit: 2 });

      // Mock root log has no resource or instrumentationScope.
      store.add(factory.createRootLog());

      const [limitLog] = store.getLogsToExport();
      expect(limitLog.resource.attributes).toEqual({});
      expect(limitLog.instrumentationScope).toEqual({ name: CRASHLYTICS_TYPE });
      expect(() =>
        JsonLogsSerializer.serializeRequest([limitLog])
      ).not.toThrow();
    });

    it('should forget the first dropped event when cleared', () => {
      const { store, factory } = setupState({ bufferLimit: 0, queueLimit: 2 });
      store.add({
        ...factory.createRootLog(),
        attributes: { 'session.id': 'session-1' }
      } as unknown as ReadWriteLogRecord);
      store.clear();
      expect(store.getLogsToExport()).toHaveLength(0);

      store.add(factory.createRootLog());
      expect(store.getLogsToExport()[0].attributes).toEqual({});
    });

    it('should not add and as a result not export any additional root event if already added', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 3 });

      const expectedRootSpan = factory.createRootSpan('trace-1');

      store.add(expectedRootSpan);
      store.add(expectedRootSpan); // should not add again
      store.update(expectedRootSpan);
      store.add(expectedRootSpan); // should not add again

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([expectedRootSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(1);
      expect(store.totalTelemetryCount).toBe(1);
    });

    it('should not add and as a result not export any additional child event if already added', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 3 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const expectedChildSpan = factory.createChildSpan('trace-1');

      store.add(existingRootSpan);
      store.add(expectedChildSpan);
      store.add(expectedChildSpan); // should not add again
      store.update(existingRootSpan);

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([existingRootSpan, expectedChildSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(2);
      expect(store.totalTelemetryCount).toBe(2);
    });

    it('should not add any child event if its root span has not been added', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 3 });

      const ignoredChildSpan = factory.createChildSpan('trace-1');
      const ignoredChildLog = factory.createChildSpan('trace-1');

      store.add(ignoredChildSpan);
      store.add(ignoredChildLog);

      expect(store.totalTelemetryCount).toBe(0);
    });

    it('should not add any child event if its root span must be evicted in the add', () => {
      const { store, factory } = setupState({ bufferLimit: 1, queueLimit: 1 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const ignoredChildLog = factory.createChildLog('trace-1');

      store.add(existingRootSpan);
      store.update(existingRootSpan);
      store.add(ignoredChildLog); // could be added asynchronously after its root span updates

      expect(store.totalTelemetryCount).toBe(0);
    });
  });

  describe('Event cannot be made exportable', () => {
    it('should not create any additional exportable root span if already exportable', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 3 });

      const expectedRootSpan = factory.createRootSpan('trace-1');

      store.add(expectedRootSpan);
      store.update(expectedRootSpan);
      store.update(expectedRootSpan); // should not export again

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([expectedRootSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(1);
      expect(store.totalTelemetryCount).toBe(1);
    });

    it('should not create an exportable child span if child span is directly queued for export', () => {
      const { store, factory } = setupState({ bufferLimit: 3, queueLimit: 3 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const ignoredChildSpan = factory.createChildSpan('trace-1');

      store.add(existingRootSpan);
      store.add(ignoredChildSpan);
      store.update(ignoredChildSpan); // should not export

      expect(store.getSpansToExport()).toHaveLength(0);
    });
  });

  describe('Clear events from store', () => {
    it('should reset telemetry count to 0 and return no spans/logs for export', () => {
      const { store, factory } = setupState({ bufferLimit: 4, queueLimit: 2 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildSpan = factory.createChildSpan('trace-1');
      const existingChildLog = factory.createChildLog('trace-1');
      const existingRootLog = factory.createRootLog();

      store.add(existingRootSpan);
      store.add(existingChildSpan);
      store.add(existingChildLog);
      store.add(existingRootLog);
      store.update(existingRootSpan);

      store.clear();

      expect(store.getSpansToExport()).toHaveLength(0);
      expect(store.getLogsToExport()).toHaveLength(0);
      expect(store.totalTelemetryCount).toBe(0);
    });

    it('should return no limit log for export if previously triggered', () => {
      const { store, factory } = setupState({ bufferLimit: 0, queueLimit: 2 });

      const ignoredRootLog = factory.createRootLog();

      store.add(ignoredRootLog); // triggers limit log to be exported as root log is dropped

      store.clear();

      expect(store.getLogsToExport()).toHaveLength(0);
    });
  });

  describe('Test assertion that duplicated spans will be treated identically while duplicated logs will be treated differently', () => {
    it('should treat two identical child spans of different memory as the same event', () => {
      const { store, factory } = setupState({ bufferLimit: 4, queueLimit: 2 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildSpan = factory.createChildSpan('trace-1', 'span-2');
      const ignoredChildSpanCopy = factory.createChildSpan('trace-1', 'span-2'); // Structurally identical

      store.add(existingRootSpan);
      store.add(existingChildSpan);
      store.add(ignoredChildSpanCopy);
      store.update(existingRootSpan);

      expect(store.getSpansToExport()).toEqual(
        expect.arrayContaining([existingRootSpan, existingChildSpan])
      );
      expect(store.getSpansToExport()).toHaveLength(2);
    });

    it('should treat two identical child logs of different memory as different events', () => {
      const { store, factory } = setupState({ bufferLimit: 4, queueLimit: 2 });

      const existingRootSpan = factory.createRootSpan('trace-1');
      const existingChildLog = factory.createChildLog('trace-1');
      const expectedChildLogCopy = factory.createChildLog('trace-1'); // Structurally identical

      store.add(existingRootSpan);
      store.add(existingChildLog);
      store.add(expectedChildLogCopy);
      store.update(existingRootSpan);

      expect(store.getLogsToExport()).toEqual(
        expect.arrayContaining([existingChildLog, expectedChildLogCopy])
      );
      expect(store.getLogsToExport()).toHaveLength(2);
    });
  });
});

describe('RootTelemetryQueue', () => {
  it('should initialize empty', () => {
    const queue = new RootTelemetryQueue(2);
    expect(queue.size).toBe(0);
    expect(queue.peek()).toBeUndefined();
    expect(queue.dequeue()).toBeUndefined();
  });

  it('should enqueue and dequeue in FIFO order with circular wrapping', () => {
    const queue = new RootTelemetryQueue(3);
    queue.enqueue('a');
    queue.enqueue('b');

    expect(queue.size).toBe(2);
    expect(queue.peek()).toBe('a');

    expect(queue.dequeue()).toBe('a'); // head = 1, tail = 2

    // Enqueuing here wraps the tail pointer around the circular array to index 0
    queue.enqueue('c');

    expect(queue.size).toBe(2);
    expect(queue.peek()).toBe('b');

    queue.enqueue('d'); // head = 1, tail = 1 (queue is now full)

    expect(queue.size).toBe(3);
    expect(queue.peek()).toBe('b');

    expect(queue.dequeue()).toBe('b'); // head = 2, tail = 1
    expect(queue.dequeue()).toBe('c'); // head = 0, tail = 1
    expect(queue.dequeue()).toBe('d'); // head = 1, tail = 1

    expect(queue.size).toBe(0);
    expect(queue.dequeue()).toBeUndefined();
  });

  it('should not enqueue when limit is exceeded', () => {
    const queue = new RootTelemetryQueue(2);
    queue.enqueue('a');
    queue.enqueue('b');

    // Third item exceeds limit of 2, should do nothing
    queue.enqueue('c');
    expect(queue.size).toBe(2);
    expect(queue.peek()).toBe('a');
  });

  it('should clear the queue', () => {
    const queue = new RootTelemetryQueue(2);
    queue.enqueue('a');
    queue.enqueue('b');
    queue.clear();
    expect(queue.size).toBe(0);
    expect(queue.peek()).toBeUndefined();
  });

  it('should throw an error if limit is less than or equal to 0', () => {
    expect(() => new RootTelemetryQueue(0)).toThrow(
      'Limit must be a positive integer greater than 0'
    );
    expect(() => new RootTelemetryQueue(-5)).toThrow(
      'Limit must be a positive integer greater than 0'
    );
  });
});
