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

import { Context } from '@opentelemetry/api';
import { SpanProcessor, ReadableSpan, Span } from '@opentelemetry/sdk-trace';
import {
  ATTR_URL_FULL,
  ATTR_USER_AGENT_ORIGINAL
} from '@opentelemetry/semantic-conventions';
import { AttributesStore } from '../attributes-store';
import { stripUrlQueryAndFragment } from '../helpers';

/**
 * An OpenTelemetry SpanProcessor that enriches spans with dynamic Firebase attributes
 * on start, strips query strings and fragments from `url.full`, and removes unwanted
 * attributes (such as `user_agent.original`) on end.
 *
 * @internal
 */
export class FirebaseAttributesSpanProcessor implements SpanProcessor {
  constructor(
    private attributesStore: AttributesStore,
    private redactUrls = true
  ) {}

  onStart(span: Span, _parentContext?: Context): void {
    const dynamicAttributes = this.attributesStore.getSpanAttributes();
    for (const [key, value] of Object.entries(dynamicAttributes)) {
      if (value !== undefined && span.attributes?.[key] === undefined) {
        span.setAttribute(key, value);
      }
    }

    if (this.redactUrls) {
      const urlFull = span.attributes?.[ATTR_URL_FULL];
      if (typeof urlFull === 'string') {
        const stripped = stripUrlQueryAndFragment(urlFull);
        if (stripped !== urlFull) {
          span.setAttribute(ATTR_URL_FULL, stripped);
        }
      }
    }
  }

  onEnd(span: ReadableSpan): void {
    if (span.attributes) {
      const attributes = span.attributes as Record<string, unknown>;
      delete attributes[ATTR_USER_AGENT_ORIGINAL];
      if (this.redactUrls) {
        const urlFull = attributes[ATTR_URL_FULL];
        if (typeof urlFull === 'string') {
          const stripped = stripUrlQueryAndFragment(urlFull);
          if (stripped !== urlFull) {
            attributes[ATTR_URL_FULL] = stripped;
          }
        }
      }
    }
  }

  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}
