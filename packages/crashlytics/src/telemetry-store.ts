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

import { ReadableSpan } from '@opentelemetry/sdk-trace';
import { ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { Attributes, SeverityNumber } from '@opentelemetry/api';
import { hrTime } from '@opentelemetry/core';
import { emptyResource } from '@opentelemetry/resources';
import { LOG_ATTR_KEY } from './attributes-store';
import { CRASHLYTICS_TYPE } from './constants';
import { generateUuid } from './helpers';

/** Body of the log record exported in place of the events dropped when the buffer is full. */
export const LIMIT_LOG_BODY =
  'Telemetry buffer limit reached. Some telemetry events were dropped.';

/**
 * Represents the type of a telemetry event.
 */
enum EventType {
  RootSpan,
  RootLog,
  ChildSpan,
  ChildLog
}

/**
 * Represents the identifier for a telemetry event buffer, which can be a trace ID or a generated UUID.
 */
type EventId = string;

/**
 * Represents the type of telemetry data buffered in memory.
 * Can be a TraceEvents collection containing spans and logs for a trace, or a standalone ReadWriteLogRecord.
 */
type EventData = TraceEvents | ReadWriteLogRecord;

/**
 * Represents the unique identifier for a span, typically a 16-character hexadecimal string.
 */
type SpanId = string;

/**
 * Checks if a telemetry event is a Span.
 *
 * @param event - The telemetry event to check.
 */
function isSpan(
  event: ReadableSpan | ReadWriteLogRecord
): event is ReadableSpan {
  return typeof event.spanContext === 'function';
}

/**
 * Retrieves the SpanId associated with a span.
 *
 * @param span - The span.
 */
function getSpanId(span: ReadableSpan): SpanId {
  return span.spanContext().spanId;
}

/**
 * Checks if a telemetry event (span or log) is a root event.
 *
 * @param event - The telemetry event to check.
 */
function isRootEvent(event: ReadableSpan | ReadWriteLogRecord): boolean {
  if (isSpan(event)) {
    return event.parentSpanContext === undefined;
  } else {
    return event.spanContext?.traceId === undefined;
  }
}

/**
 * Calculates the EventType of a given telemetry event.
 *
 * @param event - The telemetry event.
 */
function getEventType(event: ReadableSpan | ReadWriteLogRecord): EventType {
  if (isSpan(event)) {
    return isRootEvent(event) ? EventType.RootSpan : EventType.ChildSpan;
  } else {
    return isRootEvent(event) ? EventType.RootLog : EventType.ChildLog;
  }
}

/**
 * Represents a collection of spans and logs associated with a root span/trace.
 */
class TraceEvents {
  // TODO: add unique id mappings to handle idempotency issue with duplicated events of different references
  logs = new Set<ReadWriteLogRecord>();
  spans = new Map<SpanId, ReadableSpan>();
  isTraceQueuedForExport = false;

  /**
   * Adds a telemetry event (span or log) to the collection.
   *
   * @param event - The telemetry event to add.
   */
  add(event: ReadableSpan | ReadWriteLogRecord): void {
    if (isSpan(event)) {
      this.spans.set(getSpanId(event), event);
    } else {
      this.logs.add(event);
    }
  }

  /**
   * Checks if a telemetry event is already in the collection.
   *
   * @param event - The telemetry event to check.
   */
  has(event: ReadableSpan | ReadWriteLogRecord): boolean {
    return isSpan(event)
      ? this.spans.has(getSpanId(event))
      : this.logs.has(event);
  }
}

/**
 * A shared storage engine that buffers telemetry logs and spans in memory,
 * organizing them by trace/log hierarchies and managing structural capacity limits.
 *
 * @internal
 */
export class TelemetryStore {
  static readonly DEFAULT_BUFFER_LIMIT = 1000;

  private readonly _rootTelemetryQueue: RootTelemetryQueue;
  private readonly _bufferLimit: number;
  private readonly _telemetryBufferMap = new Map<EventId, EventData>();
  private _totalTelemetryCount = 0;
  private _shouldAddLimitLog = false; // Flag indicating whether a limit log entry should be added when buffer limits are exceeded.
  // The first event dropped because the buffer was full. The limit log borrows its resource,
  // instrumentation scope and session ID so that it can be processed and exported like any other
  // log record.
  private _firstDroppedEvent?: ReadableSpan | ReadWriteLogRecord;

  /**
   * Creates a new instance of TelemetryStore.
   *
   * @param bufferLimit - The maximum total count of telemetry items (spans + logs) allowed in the store. Defaults to 1000.
   * @param queueLimit - The maximum number of root telemetry items allowed in the eviction queue. Defaults to 100.
   */
  constructor(
    bufferLimit = TelemetryStore.DEFAULT_BUFFER_LIMIT,
    queueLimit?: number
  ) {
    this._bufferLimit = bufferLimit;
    this._rootTelemetryQueue = new RootTelemetryQueue(queueLimit);
  }

  /** The total count of all telemetry items (spans and logs) currently in the store. */
  get totalTelemetryCount(): number {
    return this._totalTelemetryCount;
  }

  /**
   * Adds a telemetry event (either a span or log) to the store.
   * Organizes the events by their trace or standalone hierarchies and evicts the oldest items if capacity is exceeded.
   *
   * @param event - The telemetry event to add.
   */
  add(event: ReadableSpan | ReadWriteLogRecord): void {
    const eventId = this._getEventId(event);

    // We have a root event that already exists in the buffer, exit
    if (isRootEvent(event) && this._telemetryBufferMap.has(eventId)) {
      return;
    }

    // We have a child event who has no root in the buffer because we stopped collection
    if (!isRootEvent(event) && !this._telemetryBufferMap.has(eventId)) {
      return;
    }

    if (!this._bufferHasCapacity()) {
      if (this._isQueueEmpty()) {
        this._shouldAddLimitLog = true;
        this._firstDroppedEvent ??= event;
        return;
      }
      this._evictOldest();
    }

    const eventType = getEventType(event);
    switch (eventType) {
      case EventType.RootSpan: {
        const traceEvents = new TraceEvents();
        traceEvents.add(event);
        this._telemetryBufferMap.set(eventId, traceEvents);
        this._totalTelemetryCount++;
        return;
      }
      case EventType.RootLog: {
        this._telemetryBufferMap.set(eventId, event as ReadWriteLogRecord);
        if (this._rootTelemetryQueue.isFull()) {
          this._evictOldest();
        }
        this._rootTelemetryQueue.enqueue(eventId);
        this._totalTelemetryCount++;
        return;
      }
      case EventType.ChildSpan:
      case EventType.ChildLog: {
        const traceEvents = this._telemetryBufferMap.get(eventId);
        if (
          traceEvents &&
          traceEvents instanceof TraceEvents &&
          !traceEvents.has(event)
        ) {
          traceEvents.add(event);
          this._totalTelemetryCount++;
        }
        return;
      }
      default:
        break;
    }
  }

  /**
   * Updates an existing span in the store.
   * If the span is a root span, it enqueues it, marking it as completed.
   *
   * @param event - The span to update.
   */
  update(event: ReadableSpan): void {
    if (!isRootEvent(event)) {
      return;
    }

    const eventId = this._getEventId(event);
    const traceEvents = this._telemetryBufferMap.get(eventId);
    if (traceEvents && traceEvents instanceof TraceEvents) {
      if (traceEvents.isTraceQueuedForExport) {
        return;
      }
      if (this._rootTelemetryQueue.isFull()) {
        this._evictOldest();
      }
      this._rootTelemetryQueue.enqueue(eventId);
      traceEvents.isTraceQueuedForExport = true;
    }
  }

  /**
   * Gets all buffered spans from completed root traces currently in the queue.
   */
  getSpansToExport(): ReadableSpan[] {
    const spans: ReadableSpan[] = [];
    for (const key of this._rootTelemetryQueue.getValues()) {
      const item = this._telemetryBufferMap.get(key);
      if (item instanceof TraceEvents) {
        spans.push(...item.spans.values());
      }
    }
    return spans;
  }

  /**
   * Gets all buffered log records from completed root traces and standalone root logs currently in the queue.
   */
  getLogsToExport(): ReadWriteLogRecord[] {
    const logs: ReadWriteLogRecord[] = [];

    if (this._shouldAddLimitLog) {
      logs.push(this._createLimitLog());
    }

    for (const key of this._rootTelemetryQueue.getValues()) {
      const item = this._telemetryBufferMap.get(key);
      if (item instanceof TraceEvents) {
        logs.push(...item.logs);
      } else if (item) {
        logs.push(item);
      }
    }
    return logs;
  }

  /** Clear all buffered telemetry and reset state. */
  clear(): void {
    this._rootTelemetryQueue.clear();
    this._telemetryBufferMap.clear();
    this._totalTelemetryCount = 0;
    this._shouldAddLimitLog = false;
    this._firstDroppedEvent = undefined;
  }

  /**
   * Creates the log record reporting that the buffer was full and events were dropped.
   *
   * It is not emitted through a logger, so it carries every field the log record processor, the
   * session sampler and the OTLP serializer read (`resource`, `instrumentationScope`, `hrTime`,
   * `attributes`), borrowed from the first dropped event (falling back to empty defaults if
   * missing), and that event's session ID so that the backend can attribute it to the session.
   */
  private _createLimitLog(): ReadWriteLogRecord {
    const droppedEvent = this._firstDroppedEvent;
    const attributes: Attributes = {};
    const sessionId = droppedEvent?.attributes?.[LOG_ATTR_KEY.SESSION_ID];
    if (sessionId !== undefined) {
      attributes[LOG_ATTR_KEY.SESSION_ID] = sessionId;
    }
    const now = hrTime();
    return {
      hrTime: now,
      hrTimeObserved: now,
      severityNumber: SeverityNumber.INFO,
      severityText: 'INFO',
      body: LIMIT_LOG_BODY,
      attributes,
      droppedAttributesCount: 0,
      resource: droppedEvent?.resource ?? emptyResource(),
      instrumentationScope: droppedEvent?.instrumentationScope ?? {
        name: CRASHLYTICS_TYPE
      }
    } as unknown as ReadWriteLogRecord;
  }

  /**
   * Retrieves the ID associated with a telemetry event.
   * For root logs, generates a new UUID.
   *
   * @param event - The telemetry event.
   */
  private _getEventId(event: ReadableSpan | ReadWriteLogRecord): EventId {
    if (isSpan(event)) {
      return event.spanContext().traceId;
    } else {
      return event.spanContext?.traceId ?? generateUuid();
    }
  }

  /**
   * Checks if the buffer currently has capacity for more telemetry events.
   */
  private _bufferHasCapacity(): boolean {
    return this._totalTelemetryCount < this._bufferLimit;
  }

  /**
   * Checks if the root telemetry queue is empty.
   */
  private _isQueueEmpty(): boolean {
    return this._rootTelemetryQueue.size === 0;
  }

  /**
   * Evicts the oldest root telemetry item (trace or root log) to free up buffer capacity.
   */
  private _evictOldest(): void {
    const evictedTraceId = this._rootTelemetryQueue.dequeue();
    if (evictedTraceId) {
      this._maybeEvictIdFromBuffer(evictedTraceId);
    }
  }

  /**
   * Evicts a telemetry item (either a trace hierarchy or a standalone root log record) from the buffer
   * and decrements its size from the total telemetry counter.
   *
   * @param key - The map key (trace ID or log UUID) to evict.
   */
  private _maybeEvictIdFromBuffer(key: EventId): void {
    const eventData = this._telemetryBufferMap.get(key);
    if (eventData) {
      if (eventData instanceof TraceEvents) {
        this._totalTelemetryCount -= eventData.spans.size + eventData.logs.size;
      } else {
        this._totalTelemetryCount -= 1;
      }
      this._telemetryBufferMap.delete(key);
    }
  }
}

/**
 * A type-safe queue designed for telemetry tracking with amortized O(1) performance
 * for both enqueue and dequeue operations.
 *
 * @internal
 */
export class RootTelemetryQueue {
  static readonly DEFAULT_LIMIT = 100;
  private readonly _items: Array<EventId | undefined>;
  private _head = 0;
  private _tail = 0;
  private _size = 0;

  /**
   * Creates a new instance of RootTelemetryQueue.
   *
   * @param _limit - The maximum size limit of the queue. Defaults to 100.
   */
  constructor(private readonly _limit = RootTelemetryQueue.DEFAULT_LIMIT) {
    if (_limit <= 0) {
      throw new Error('Limit must be a positive integer greater than 0');
    }
    this._items = new Array(this._limit).fill(undefined);
  }

  /**
   * Gets the current number of items in the queue.
   */
  get size(): number {
    return this._size;
  }

  /**
   * Checks if the queue has reached its maximum size limit.
   */
  isFull(): boolean {
    return this._size === this._limit;
  }

  /**
   * Enqueues an item into the queue.
   * If the queue is already full, this operation does nothing.
   *
   * @param item - The item to enqueue.
   */
  enqueue(item: EventId): void {
    if (this._size === this._limit) {
      return;
    }
    this._items[this._tail] = item;
    this._tail = (this._tail + 1) % this._limit;
    this._size++;
  }

  /**
   * Dequeues the oldest item from the queue.
   */
  dequeue(): EventId | undefined {
    if (this._size === 0) {
      return undefined;
    }
    const item = this._items[this._head];
    this._items[this._head] = undefined;
    this._head = (this._head + 1) % this._limit;
    this._size--;
    return item;
  }

  /**
   * Gets the oldest item from the queue without removing it, or `undefined` if the queue is empty.
   */
  peek(): EventId | undefined {
    if (this._size === 0) {
      return undefined;
    }
    return this._items[this._head];
  }

  /**
   * Gets the ordered items currently in the queue.
   */
  getValues(): EventId[] {
    const result: EventId[] = [];
    for (let i = 0; i < this._size; i++) {
      const idx = (this._head + i) % this._items.length;
      if (this._items[idx]) {
        result.push(this._items[idx]);
      }
    }
    return result;
  }

  /**
   * Clears all items from the queue and resets its state.
   */
  clear(): void {
    this._items.fill(undefined);
    this._head = 0;
    this._tail = 0;
    this._size = 0;
  }
}
