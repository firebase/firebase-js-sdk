/**
 * @license
 * Copyright 2025 Google LLC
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
  LogRecordProcessor,
  ReadWriteLogRecord
} from '@opentelemetry/sdk-logs';
import { AnyValue, Context, trace } from '@opentelemetry/api';
import { ATTR_URL_FULL } from '@opentelemetry/semantic-conventions';
import { AttributesStore, LOG_ATTR_KEY } from '../attributes-store';
import { WEB_VITAL_EVENT_NAME, WEB_VITAL_NAME_ATTR } from '../constants';
import { sanitizeUrlsInJson, stripUrlQueryAndFragment } from '../helpers';

/**
 * An OpenTelemetry LogRecordProcessor that enriches log records with dynamic Firebase attributes
 * (such as Installation ID, active session ID, trace context, and custom attributes) and strips
 * query strings and fragments from `url.full` upon emission.
 *
 * @internal
 */
export class FirebaseAttributesLogProcessor implements LogRecordProcessor {
  constructor(
    private attributesStore: AttributesStore,
    private projectId?: string,
    private redactUrls = true
  ) {}

  onEmit(logRecord: ReadWriteLogRecord, context?: Context): void {
    if (!logRecord.attributes) {
      (logRecord as { attributes: Record<string, unknown> }).attributes = {};
    }

    const dynamicAttributes = this.attributesStore.getLogAttributes();

    for (const [key, value] of Object.entries(dynamicAttributes)) {
      if (value !== undefined) {
        logRecord.attributes[key] ??= value as AnyValue;
      }
    }

    const spanContext =
      logRecord.spanContext ??
      (context ? trace.getSpanContext(context) : undefined) ??
      trace.getActiveSpan()?.spanContext();

    if (spanContext?.traceId && spanContext?.spanId && this.projectId) {
      logRecord.attributes[LOG_ATTR_KEY.TRACE] ??=
        `projects/${this.projectId}/traces/${spanContext.traceId}`;
      logRecord.attributes[LOG_ATTR_KEY.SPAN_ID] ??= spanContext.spanId;
    }

    if (this.redactUrls) {
      if (
        (logRecord.eventName === WEB_VITAL_EVENT_NAME ||
          logRecord.attributes[WEB_VITAL_NAME_ATTR] !== undefined) &&
        typeof logRecord.body === 'string'
      ) {
        const sanitizedBody = sanitizeUrlsInJson(logRecord.body);
        if (sanitizedBody !== logRecord.body) {
          logRecord.body = sanitizedBody;
        }
      }

      const urlFull = logRecord.attributes[ATTR_URL_FULL];
      if (typeof urlFull === 'string') {
        const stripped = stripUrlQueryAndFragment(urlFull);
        if (stripped !== urlFull) {
          logRecord.attributes[ATTR_URL_FULL] = stripped;
        }
      }
    }
  }

  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}
