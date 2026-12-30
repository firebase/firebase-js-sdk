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

import { ReadableSpan, Span } from '@opentelemetry/sdk-trace';
import {
  ATTR_URL_FULL,
  ATTR_USER_AGENT_ORIGINAL
} from '@opentelemetry/semantic-conventions';
import { FirebaseAttributesSpanProcessor } from './attributes-span-processor';
import { AttributesStore, SPAN_ATTR_KEY } from '../attributes-store';
import { ROOT_CONTEXT } from '@opentelemetry/api';

describe('FirebaseAttributesSpanProcessor', () => {
  let attributesStore: AttributesStore;

  beforeEach(() => {
    attributesStore = new AttributesStore(
      { projectId: 'test-project', appId: 'test-app' },
      { appVersion: '1.2.3', region: 'us-central1' }
    );
  });

  it('should only delete user_agent.original from span attributes', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const mockSpan = {
      attributes: {
        [ATTR_USER_AGENT_ORIGINAL]:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        'other.attr': 'keep-me'
      }
    } as unknown as ReadableSpan;

    processor.onEnd(mockSpan);

    expect(mockSpan.attributes[ATTR_USER_AGENT_ORIGINAL]).toBeUndefined();
    expect(mockSpan.attributes['other.attr']).toBe('keep-me');
  });

  it('should enrich span with dynamic attributes from attributesStore onStart', () => {
    attributesStore.setSessionId('test-session-123');
    attributesStore.setRoutePathProvider(() => '/dashboard');

    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const setAttributesRecord: Record<string, unknown> = {};

    const mockSpan = {
      attributes: {},
      setAttribute: (key: string, value: unknown) => {
        setAttributesRecord[key] = value;
      }
    } as unknown as Span;

    processor.onStart(mockSpan, ROOT_CONTEXT);

    expect(setAttributesRecord[SPAN_ATTR_KEY.GCP_RESOURCE_NAME]).toBe(
      '//clienttelemetry.googleapis.com/projects/test-project/locations/us-central1/'
    );
    expect(setAttributesRecord[SPAN_ATTR_KEY.SERVICE_VERSION]).toBe('1.2.3');
    expect(setAttributesRecord[SPAN_ATTR_KEY.SESSION_ID]).toBe(
      'test-session-123'
    );
    expect(setAttributesRecord[SPAN_ATTR_KEY.APP_SCREEN_ID]).toBe('/dashboard');
  });

  it('should not overwrite existing attributes on span', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const mockSpan = {
      attributes: {
        [SPAN_ATTR_KEY.SERVICE_VERSION]: 'custom-version'
      },
      setAttribute: (key: string, value: unknown) => {
        (mockSpan.attributes as Record<string, unknown>)[key] = value;
      }
    } as unknown as Span;

    processor.onStart(mockSpan, ROOT_CONTEXT);

    expect(mockSpan.attributes[SPAN_ATTR_KEY.SERVICE_VERSION]).toBe(
      'custom-version'
    );
  });

  it('should not throw if span.attributes is undefined onStart or onEnd', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const mockSpan = {
      setAttribute: () => {}
    } as unknown as Span;

    expect(() => processor.onStart(mockSpan, ROOT_CONTEXT)).not.toThrow();
    expect(() =>
      processor.onEnd(mockSpan as unknown as ReadableSpan)
    ).not.toThrow();
  });

  it('should strip query strings and fragments from url.full onStart', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const mockSpan = {
      attributes: {
        [ATTR_URL_FULL]: 'https://app.example.com/verify?token=abc#step=2'
      },
      setAttribute: (key: string, value: unknown) => {
        (mockSpan.attributes as Record<string, unknown>)[key] = value;
      }
    } as unknown as Span;

    processor.onStart(mockSpan, ROOT_CONTEXT);

    expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
      'https://app.example.com/verify'
    );
  });

  it('should strip query strings and fragments from url.full onEnd', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const mockSpan = {
      attributes: {
        [ATTR_URL_FULL]: 'https://app.example.com/verify?token=abc#step=2'
      }
    } as unknown as ReadableSpan;

    processor.onEnd(mockSpan);

    expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
      'https://app.example.com/verify'
    );
  });

  it('should leave clean url.full unchanged onStart and onEnd', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const setAttribute = vi.fn();
    const cleanSpan = {
      attributes: {
        [ATTR_URL_FULL]: 'https://app.example.com/verify'
      },
      setAttribute
    } as unknown as Span;

    processor.onStart(cleanSpan, ROOT_CONTEXT);
    expect(setAttribute).not.toHaveBeenCalledWith(
      ATTR_URL_FULL,
      expect.anything()
    );
    processor.onEnd(cleanSpan as unknown as ReadableSpan);
    expect(cleanSpan.attributes[ATTR_URL_FULL]).toBe(
      'https://app.example.com/verify'
    );
  });

  it('should ignore non-string url.full onStart and onEnd', () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    const nonStringSpan = {
      attributes: {
        [ATTR_URL_FULL]: 12345
      },
      setAttribute: vi.fn()
    } as unknown as Span;

    processor.onStart(nonStringSpan, ROOT_CONTEXT);
    processor.onEnd(nonStringSpan as unknown as ReadableSpan);
    expect(nonStringSpan.attributes[ATTR_URL_FULL]).toBe(12345);
  });

  it('should leave url.full untouched onStart and onEnd when redactUrls is false', () => {
    const processor = new FirebaseAttributesSpanProcessor(
      attributesStore,
      false
    );
    const fullUrl = 'https://app.example.com/verify?token=abc#step=2';
    const mockSpan = {
      attributes: {
        [ATTR_URL_FULL]: fullUrl
      },
      setAttribute: (key: string, value: unknown) => {
        (mockSpan.attributes as Record<string, unknown>)[key] = value;
      }
    } as unknown as Span;

    processor.onStart(mockSpan, ROOT_CONTEXT);
    expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(fullUrl);

    processor.onEnd(mockSpan as unknown as ReadableSpan);
    expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(fullUrl);
  });

  describe('url.full templating', () => {
    it.each(['documentLoad', 'documentFetch'])(
      'should template url.full in onEnd and strip query/fragment on %s spans when redactUrls is true',
      spanName => {
        attributesStore.setRoutePathProvider(() => '/users/:id');
        const processor = new FirebaseAttributesSpanProcessor(
          attributesStore,
          true
        );
        const mockSpan = {
          name: spanName,
          attributes: {} as Record<string, unknown>,
          setAttribute: (key: string, value: unknown) => {
            mockSpan.attributes[key] = value;
          }
        };

        // Mirrors DocumentLoadInstrumentation: startSpan() -> setAttribute(url.full) -> end()
        processor.onStart(mockSpan as unknown as Span, ROOT_CONTEXT);
        mockSpan.setAttribute(
          ATTR_URL_FULL,
          'https://app.example.com/users/12345?page=2#bio'
        );
        processor.onEnd(mockSpan as unknown as ReadableSpan);

        expect(mockSpan.attributes[SPAN_ATTR_KEY.APP_SCREEN_ID]).toBe(
          '/users/:id'
        );
        expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
          'https://app.example.com/users/:id'
        );
      }
    );

    it.each(['documentLoad', 'documentFetch'])(
      'should template url.full in onEnd and preserve query/fragment on %s spans when redactUrls is false',
      spanName => {
        attributesStore.setRoutePathProvider(() => '/users/:id');
        const processor = new FirebaseAttributesSpanProcessor(
          attributesStore,
          false
        );
        const mockSpan = {
          name: spanName,
          attributes: {} as Record<string, unknown>,
          setAttribute: (key: string, value: unknown) => {
            mockSpan.attributes[key] = value;
          }
        };

        processor.onStart(mockSpan as unknown as Span, ROOT_CONTEXT);
        mockSpan.setAttribute(
          ATTR_URL_FULL,
          'https://app.example.com/users/12345?page=2#bio'
        );
        processor.onEnd(mockSpan as unknown as ReadableSpan);

        expect(mockSpan.attributes[SPAN_ATTR_KEY.APP_SCREEN_ID]).toBe(
          '/users/:id'
        );
        expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
          'https://app.example.com/users/:id?page=2#bio'
        );
      }
    );

    it('should not template url.full during onStart (templating runs only in onEnd)', () => {
      attributesStore.setRoutePathProvider(() => '/users/:id');
      const processor = new FirebaseAttributesSpanProcessor(attributesStore);
      const mockSpan = {
        name: 'documentLoad',
        attributes: {
          [ATTR_URL_FULL]: 'https://app.example.com/users/12345'
        } as Record<string, unknown>,
        setAttribute: (key: string, value: unknown) => {
          mockSpan.attributes[key] = value;
        }
      };

      processor.onStart(mockSpan as unknown as Span, ROOT_CONTEXT);
      expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/12345'
      );

      processor.onEnd(mockSpan as unknown as ReadableSpan);
      expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/:id'
      );
    });

    it('should omit app.screen.id and leave url.full pathname unchanged when no router pattern is resolved', () => {
      const processor = new FirebaseAttributesSpanProcessor(attributesStore);
      const mockSpan = {
        name: 'documentLoad',
        attributes: {} as Record<string, unknown>,
        setAttribute: (key: string, value: unknown) => {
          mockSpan.attributes[key] = value;
        }
      };

      processor.onStart(mockSpan as unknown as Span, ROOT_CONTEXT);
      mockSpan.setAttribute(
        ATTR_URL_FULL,
        'https://app.example.com/users/12345'
      );
      processor.onEnd(mockSpan as unknown as ReadableSpan);

      expect(mockSpan.attributes[SPAN_ATTR_KEY.APP_SCREEN_ID]).toBeUndefined();
      expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(
        'https://app.example.com/users/12345'
      );
    });

    it.each([
      ['resourceFetch', 'https://cdn.example.com/static/app.js'],
      ['GET', 'https://api.example.com/v1/users/12345'],
      ['POST', 'https://api.example.com/v1/orders/67890']
    ])(
      'should not template url.full on non-page %s spans even when app.screen.id is set',
      (spanName, url) => {
        attributesStore.setRoutePathProvider(() => '/users/:id');
        const processor = new FirebaseAttributesSpanProcessor(attributesStore);
        const mockSpan = {
          name: spanName,
          attributes: { [ATTR_URL_FULL]: url } as Record<string, unknown>,
          setAttribute: (key: string, value: unknown) => {
            mockSpan.attributes[key] = value;
          }
        };

        processor.onStart(mockSpan as unknown as Span, ROOT_CONTEXT);
        processor.onEnd(mockSpan as unknown as ReadableSpan);

        expect(mockSpan.attributes[ATTR_URL_FULL]).toBe(url);
      }
    );
  });

  it('should gracefully handle forceFlush and shutdown calls', async () => {
    const processor = new FirebaseAttributesSpanProcessor(attributesStore);
    await processor.forceFlush();
    await processor.shutdown();
  });
});
