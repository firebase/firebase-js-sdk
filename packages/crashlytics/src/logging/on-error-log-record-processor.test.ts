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

import { ExportResult, ExportResultCode } from '@opentelemetry/core';
import {
  LogRecordExporter,
  ReadableLogRecord,
  ReadWriteLogRecord
} from '@opentelemetry/sdk-logs';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { OnErrorLogRecordProcessor } from './on-error-log-record-processor';
import { Attributes } from '@opentelemetry/api';
import { ReadableSpan } from '@opentelemetry/sdk-trace';
import { ERROR_LOGGER_NAME } from '../constants';
import { LIMIT_LOG_BODY, TelemetryStore } from '../telemetry-store';

class MockLogRecordExporter implements LogRecordExporter {
  exportedLogs: ReadableLogRecord[] = [];
  shutdownCount = 0;

  export(
    logs: ReadableLogRecord[],
    resultCallback: (result: ExportResult) => void
  ): void {
    this.exportedLogs.push(...logs);
    resultCallback({ code: ExportResultCode.SUCCESS });
  }

  shutdown(): Promise<void> {
    this.shutdownCount++;
    return Promise.resolve();
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

function createMockLog(
  body: string,
  attributes: Attributes = {},
  resource = resourceFromAttributes({})
): ReadWriteLogRecord {
  return {
    body,
    attributes,
    resource
  } as unknown as ReadWriteLogRecord;
}

describe('OnErrorLogRecordProcessor', () => {
  let mockExporter: MockLogRecordExporter;
  let telemetryStore: TelemetryStore;
  let processor: OnErrorLogRecordProcessor;
  let mockLog1: ReadWriteLogRecord;
  let mockLog2: ReadWriteLogRecord;

  beforeEach(() => {
    mockExporter = new MockLogRecordExporter();
    telemetryStore = new TelemetryStore(2, 2); // Max buffer size of 2 for testing limit
    processor = new OnErrorLogRecordProcessor(mockExporter, telemetryStore);
    mockLog1 = createMockLog('log1');
    mockLog2 = createMockLog('log2');
  });

  it('should buffer emitted log records and not export them until error occurs with flush', async () => {
    processor.onEmit(mockLog1);
    processor.onEmit(mockLog2);
    await processor.forceFlush();
    expect(mockExporter.exportedLogs).toHaveLength(0);

    processor.onErrorOccurred();
    expect(mockExporter.exportedLogs).toHaveLength(0);

    await processor.forceFlush();
    expect(mockExporter.exportedLogs).toEqual([mockLog1, mockLog2]);
  });

  it('should forward shutdown calls to exporter and clear buffer', async () => {
    processor.onEmit(mockLog1);
    await processor.shutdown();
    expect(mockExporter.shutdownCount).toBe(1);

    processor.onErrorOccurred();
    await processor.forceFlush();
    expect(mockExporter.exportedLogs).toHaveLength(0);
  });

  it('should filter out web vital log records with rating === "good"', async () => {
    processor = new OnErrorLogRecordProcessor(
      mockExporter,
      new TelemetryStore(3, 3)
    );
    const goodLog = createMockLog('good-vital', {
      'browser.web_vital.rating': 'good'
    });
    const needsImprovementLog = createMockLog('needs-improvement-vital', {
      'browser.web_vital.rating': 'needs-improvement'
    });
    const poorLog = createMockLog('poor-vital', {
      'browser.web_vital.rating': 'poor'
    });

    processor.onEmit(goodLog);
    processor.onEmit(needsImprovementLog);
    processor.onEmit(poorLog);

    processor.onErrorOccurred();
    await processor.forceFlush();
    expect(mockExporter.exportedLogs).toEqual([needsImprovementLog, poorLog]);
  });

  it('should export the limit log when the buffer is full and the export queue is empty', async () => {
    // Nothing can be buffered, so the log is dropped and replaced by the limit log on error.
    processor = new OnErrorLogRecordProcessor(
      mockExporter,
      new TelemetryStore(0, 2)
    );
    const droppedLog = createMockLog('dropped', { 'session.id': 'session-1' });
    processor.onEmit(droppedLog);

    processor.onErrorOccurred();
    await processor.forceFlush();

    expect(mockExporter.exportedLogs).toHaveLength(1);
    expect(mockExporter.exportedLogs[0]).toMatchObject({
      body: LIMIT_LOG_BODY,
      attributes: { 'session.id': 'session-1' },
      resource: droppedLog.resource
    });
  });

  describe('error records from recordError()', () => {
    function createErrorLog(traceId?: string): ReadWriteLogRecord {
      return {
        ...createMockLog('crash'),
        instrumentationScope: { name: ERROR_LOGGER_NAME },
        spanContext: traceId ? { traceId, spanId: 'span-1' } : undefined
      } as unknown as ReadWriteLogRecord;
    }

    it('should export an error record of a trace that has not completed yet', async () => {
      // An active (not yet ended) root span: its trace is buffered but not queued for export.
      telemetryStore.add({
        spanContext: () => ({ traceId: 'trace-1', spanId: 'root' }),
        parentSpanContext: undefined
      } as unknown as ReadableSpan);
      const errorLog = createErrorLog('trace-1');

      processor.onEmit(errorLog);
      processor.onErrorOccurred();
      await processor.forceFlush();

      expect(mockExporter.exportedLogs).toEqual([errorLog]);
    });

    it('should export the error record and the limit log when the buffer is full', async () => {
      processor = new OnErrorLogRecordProcessor(
        mockExporter,
        new TelemetryStore(0, 2)
      );
      const errorLog = createErrorLog();

      processor.onEmit(createMockLog('dropped breadcrumb'));
      processor.onEmit(errorLog);
      processor.onErrorOccurred();
      await processor.forceFlush();

      expect(mockExporter.exportedLogs).toHaveLength(2);
      expect(mockExporter.exportedLogs).toContain(errorLog);
      expect(mockExporter.exportedLogs).toContainEqual(
        expect.objectContaining({ body: LIMIT_LOG_BODY })
      );
    });

    it('should not buffer error records in the telemetry store', () => {
      processor.onEmit(createErrorLog());
      expect(telemetryStore.totalTelemetryCount).toBe(0);
    });
  });

  describe('multi-error scenarios simulating SDK lifecycle', () => {
    function simulateSDKErrorLifecycleCleanup(): void {
      telemetryStore.clear();
    }

    it('should buffer and export subsequent emitted log records with lifecycle cleanup', async () => {
      // First error cycle
      processor.onEmit(mockLog1);
      processor.onErrorOccurred();
      simulateSDKErrorLifecycleCleanup();
      await processor.forceFlush();
      expect(mockExporter.exportedLogs).toEqual([mockLog1]);

      // Second error cycle
      processor.onEmit(mockLog2);
      processor.onErrorOccurred();
      simulateSDKErrorLifecycleCleanup();
      await processor.forceFlush();
      expect(mockExporter.exportedLogs).toEqual([mockLog1, mockLog2]);
    });
  });
});
