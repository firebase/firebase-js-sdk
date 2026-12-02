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
  BatchLogRecordProcessor,
  BatchLogRecordProcessorBrowserOptions,
  LogRecordExporter,
  SdkLogRecord
} from '@opentelemetry/sdk-logs';
import { ERROR_LOGGER_NAME } from '../constants';
import { TelemetryStore } from '../telemetry-store';

/**
 * A BatchLogRecordProcessor that buffers all log records in memory until an error occurs.
 * Once an error occurs, it releases all buffered log records to the exporter batch processor queue.
 *
 * Error records emitted by `recordError()` are not buffered: they go straight to the export queue,
 * so they are exported even when they belong to a trace that has not completed yet, or when the
 * buffer is full.
 */
export class OnErrorLogRecordProcessor extends BatchLogRecordProcessor {
  private _store: TelemetryStore;

  constructor(exporter: LogRecordExporter, store: TelemetryStore) {
    super({
      exporter,
      disableAutoFlushOnDocumentHide: true
    } as BatchLogRecordProcessorBrowserOptions);
    this._store = store;
  }

  override onEmit(logRecord: SdkLogRecord): void {
    if (logRecord.attributes?.['browser.web_vital.rating'] === 'good') {
      return;
    }
    if (logRecord.instrumentationScope?.name === ERROR_LOGGER_NAME) {
      super.onEmit(logRecord);
      return;
    }
    this._store.add(logRecord);
  }

  override shutdown(): Promise<void> {
    this._store.clear();
    return super.shutdown();
  }

  onErrorOccurred(): void {
    const logs = this._store.getLogsToExport();
    for (const log of logs) {
      super.onEmit(log);
    }
  }
}
