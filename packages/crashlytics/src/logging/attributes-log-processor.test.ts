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

import { ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { trace, context, SpanContext, TraceFlags } from '@opentelemetry/api';
import { ATTR_URL_FULL } from '@opentelemetry/semantic-conventions';
import {
  StackContextManager,
  TracerProvider as SdkTracerProvider
} from '@opentelemetry/sdk-trace';
import { FirebaseAttributesLogProcessor } from './attributes-log-processor';
import { AttributesStore, LOG_ATTR_KEY } from '../attributes-store';

describe('FirebaseAttributesLogProcessor', () => {
  let attributesStore: AttributesStore;

  beforeEach(() => {
    attributesStore = new AttributesStore(
      { projectId: 'test-project', appId: 'test-app' },
      { customAttributes: { appLevel: 'value1' } }
    );
  });

  it('should enrich log record with dynamic attributes from attributesStore', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: { customKey: 'customValue' }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.attributes?.customKey).toBe('customValue');
    expect(logRecord.attributes?.appLevel).toBe('value1');
  });

  it('should not overwrite existing attributes on log record', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: { appLevel: 'overridden' }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.attributes?.appLevel).toBe('overridden');
  });

  it('should correlate trace and span IDs from logRecord.spanContext', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: {},
      spanContext: {
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7'
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.attributes?.[LOG_ATTR_KEY.TRACE]).toBe(
      'projects/test-project/traces/4bf92f3577b34da6a3ce929d0e0e4736'
    );
    expect(logRecord.attributes?.[LOG_ATTR_KEY.SPAN_ID]).toBe(
      '00f067aa0ba902b7'
    );
  });

  it('should correlate trace and span IDs from explicit context when spanContext is missing on record', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: {}
    } as unknown as ReadWriteLogRecord;

    const spanContext: SpanContext = {
      traceId: '1234567890abcdef1234567890abcdef',
      spanId: 'abcdef1234567890',
      traceFlags: TraceFlags.SAMPLED
    };
    const ctx = trace.setSpanContext(context.active(), spanContext);

    processor.onEmit(logRecord, ctx);

    expect(logRecord.attributes?.[LOG_ATTR_KEY.TRACE]).toBe(
      'projects/test-project/traces/1234567890abcdef1234567890abcdef'
    );
    expect(logRecord.attributes?.[LOG_ATTR_KEY.SPAN_ID]).toBe(
      'abcdef1234567890'
    );
  });

  it('should correlate trace and span IDs from ambient active span when record and context lack spanContext', async () => {
    const provider = new SdkTracerProvider();
    trace.setGlobalTracerProvider(provider);
    const contextManager = new StackContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: {}
    } as unknown as ReadWriteLogRecord;

    const spanContext: SpanContext = {
      traceId: 'fedcba0987654321fedcba0987654321',
      spanId: '0987654321fedcba',
      traceFlags: TraceFlags.SAMPLED
    };
    const ctx = trace.setSpanContext(context.active(), spanContext);

    context.with(ctx, () => {
      processor.onEmit(logRecord);
    });

    await provider.shutdown();
    context.disable();
    trace.disable();

    expect(logRecord.attributes?.[LOG_ATTR_KEY.TRACE]).toBe(
      'projects/test-project/traces/fedcba0987654321fedcba0987654321'
    );
    expect(logRecord.attributes?.[LOG_ATTR_KEY.SPAN_ID]).toBe(
      '0987654321fedcba'
    );
  });

  it('should strip query strings and fragments from url.full onEmit', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      attributes: {
        [ATTR_URL_FULL]: 'https://app.example.com/verify?token=abc#step=2'
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(
      'https://app.example.com/verify'
    );
  });

  it('should leave clean url.full unchanged onEmit', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const cleanLogRecord = {
      attributes: {
        [ATTR_URL_FULL]: 'https://app.example.com/verify'
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(cleanLogRecord);
    expect(cleanLogRecord.attributes?.[ATTR_URL_FULL]).toBe(
      'https://app.example.com/verify'
    );
  });

  it('should ignore non-string url.full onEmit', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const nonStringLogRecord = {
      attributes: {
        [ATTR_URL_FULL]: 12345
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(nonStringLogRecord);
    expect(nonStringLogRecord.attributes?.[ATTR_URL_FULL]).toBe(12345);
  });

  it('should redact URLs in browser.web_vital raw attribution JSON body onEmit', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const logRecord = {
      eventName: 'browser.web_vital',
      body: JSON.stringify({
        target: 'img#hero',
        url: 'https://cdn.example.com/hero.png?token=abc#v=2',
        navigationEntry: {
          name: 'https://app.example.com/verify?code=123#step=2'
        }
      }),
      attributes: {
        'browser.web_vital.name': 'lcp'
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(JSON.parse(logRecord.body as string)).toEqual({
      target: 'img#hero',
      url: 'https://cdn.example.com/hero.png',
      navigationEntry: {
        name: 'https://app.example.com/verify'
      }
    });
  });

  it('should not modify body of non-web-vital logs onEmit', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    const body = JSON.stringify({
      url: 'https://app.example.com/verify?token=abc#step=2'
    });
    const logRecord = {
      eventName: 'custom.event',
      body,
      attributes: {}
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.body).toBe(body);
  });

  it('should leave url.full and web_vital body untouched onEmit when redactUrls is false', () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project',
      false
    );
    const fullUrl = 'https://app.example.com/verify?token=abc#step=2';
    const rawBody = JSON.stringify({
      url: 'https://cdn.example.com/hero.png?token=abc#v=2'
    });
    const logRecord = {
      eventName: 'browser.web_vital',
      body: rawBody,
      attributes: {
        'browser.web_vital.name': 'lcp',
        [ATTR_URL_FULL]: fullUrl
      }
    } as unknown as ReadWriteLogRecord;

    processor.onEmit(logRecord);

    expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(fullUrl);
    expect(logRecord.body).toBe(rawBody);
  });

  describe('url.full templating', () => {
    it('should template url.full with app.screen.id and strip query/fragment on browser.navigation_timing logs when redactUrls is true', () => {
      attributesStore.setRoutePathProvider(() => '/users/:id');
      const processor = new FirebaseAttributesLogProcessor(
        attributesStore,
        'test-project',
        true
      );
      const logRecord = {
        eventName: 'browser.navigation_timing',
        attributes: {
          'browser.navigation_timing.type': 'navigate',
          [ATTR_URL_FULL]: 'https://app.example.com/users/12345?page=2#bio'
        }
      } as unknown as ReadWriteLogRecord;

      processor.onEmit(logRecord);

      expect(logRecord.attributes?.[LOG_ATTR_KEY.APP_SCREEN_ID]).toBe(
        '/users/:id'
      );
      expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/:id'
      );
    });

    it('should template url.full with app.screen.id and preserve query/fragment on browser.navigation_timing logs when redactUrls is false', () => {
      attributesStore.setRoutePathProvider(() => '/users/:id');
      const processor = new FirebaseAttributesLogProcessor(
        attributesStore,
        'test-project',
        false
      );
      const logRecord = {
        eventName: 'browser.navigation_timing',
        attributes: {
          'browser.navigation_timing.type': 'navigate',
          [ATTR_URL_FULL]: 'https://app.example.com/users/12345?page=2#bio'
        }
      } as unknown as ReadWriteLogRecord;

      processor.onEmit(logRecord);

      expect(logRecord.attributes?.[LOG_ATTR_KEY.APP_SCREEN_ID]).toBe(
        '/users/:id'
      );
      expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/:id?page=2#bio'
      );
    });

    it('should template url.full when identified by browser.navigation_timing.type attribute without eventName', () => {
      attributesStore.setRoutePathProvider(() => '/users/:id');
      const processor = new FirebaseAttributesLogProcessor(
        attributesStore,
        'test-project'
      );
      const logRecord = {
        attributes: {
          'browser.navigation_timing.type': 'reload',
          [ATTR_URL_FULL]: 'https://app.example.com/users/12345'
        }
      } as unknown as ReadWriteLogRecord;

      processor.onEmit(logRecord);

      expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/:id'
      );
    });

    it('should omit app.screen.id and leave url.full pathname unchanged when no router pattern is resolved', () => {
      const processor = new FirebaseAttributesLogProcessor(
        attributesStore,
        'test-project'
      );
      const logRecord = {
        eventName: 'browser.navigation_timing',
        attributes: {
          'browser.navigation_timing.type': 'navigate',
          [ATTR_URL_FULL]: 'https://app.example.com/users/12345'
        }
      } as unknown as ReadWriteLogRecord;

      processor.onEmit(logRecord);

      expect(
        logRecord.attributes?.[LOG_ATTR_KEY.APP_SCREEN_ID]
      ).toBeUndefined();
      expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/12345'
      );
    });

    it.each<[string | undefined, string]>([
      ['browser.web_vital', 'https://cdn.example.com/assets/hero.png'],
      ['browser.user_action.click', 'https://app.example.com/users/12345'],
      ['custom.event', 'https://api.example.com/v1/items/99'],
      [undefined, 'https://api.example.com/v1/orders/67890']
    ])(
      'should not template url.full on non-page %s logs even when app.screen.id is set',
      (eventName, url) => {
        attributesStore.setRoutePathProvider(() => '/users/:id');
        const processor = new FirebaseAttributesLogProcessor(
          attributesStore,
          'test-project'
        );
        const logRecord = {
          eventName,
          attributes: {
            [ATTR_URL_FULL]: url
          }
        } as unknown as ReadWriteLogRecord;

        processor.onEmit(logRecord);

        expect(logRecord.attributes?.[ATTR_URL_FULL]).toBe(url);
      }
    );
  });

  it('should gracefully handle flush and shutdown calls', async () => {
    const processor = new FirebaseAttributesLogProcessor(
      attributesStore,
      'test-project'
    );
    await processor.forceFlush();
    await processor.shutdown();
  });
});
