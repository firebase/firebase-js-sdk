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
import { AttributesStore, SPAN_ATTR_KEY } from '../attributes-store';
import {
  DOCUMENT_FETCH_SPAN_NAME,
  DOCUMENT_LOAD_SPAN_NAME
} from '../constants';
import { stripUrlQueryAndFragment, templateUrlPathname } from '../helpers';

/**
 * An OpenTelemetry SpanProcessor that enriches spans with dynamic Firebase attributes
 * on start, templates `url.full` with `app.screen.id` on `documentLoad` and `documentFetch`
 * spans on end, strips query strings and fragments from `url.full`, and removes unwanted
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

      if (
        span.name === DOCUMENT_LOAD_SPAN_NAME ||
        span.name === DOCUMENT_FETCH_SPAN_NAME
      ) {
        const urlFull = attributes[ATTR_URL_FULL];
        const screenId = attributes[SPAN_ATTR_KEY.APP_SCREEN_ID];
        if (typeof urlFull === 'string' && typeof screenId === 'string') {
          const templated = templateUrlPathname(urlFull, screenId);
          if (templated !== urlFull) {
            attributes[ATTR_URL_FULL] = templated;
          }
        }
      }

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
