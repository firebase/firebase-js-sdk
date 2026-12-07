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

import { createTracingProvider, OTLPTraceExporter } from './tracing-provider';
import { FirebaseApp } from '@firebase/app';
import { CrashlyticsOptions } from '../public-types';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import { DocumentLoadInstrumentation } from '@opentelemetry/instrumentation-document-load';
import { context, propagation, trace } from '@opentelemetry/api';
import { AttributesStore } from '../attributes-store';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { StackContextManager } from '@opentelemetry/sdk-trace';
import { CompositePropagator, ExportResultCode } from '@opentelemetry/core';
import { TelemetryStore } from '../telemetry-store';
import { FirebaseAttributesSpanProcessor } from './attributes-span-processor';
import { OnErrorSpanProcessor } from './on-error-span-processor';
import { AppCheckProvider } from '../logging/appcheck-provider';
import { Provider } from '@firebase/component';
import { AppCheckInternalComponentName } from '@firebase/app-check-interop-types';
import type { MockInstance } from 'vitest';
import { ATTR_KEY_SESSION_SAMPLING_RATE } from '../constants';
import { SamplingDecision, SessionSampler } from '../sampling/session-sampler';

describe('createTracingProvider', () => {
  let mockApp: FirebaseApp;
  let mockAttributesStore: AttributesStore;
  let mockTelemetryStore: TelemetryStore;
  let mockSpan: any;
  beforeEach(() => {
    mockApp = {
      options: {
        projectId: 'test-project',
        appId: 'test-app-id',
        apiKey: 'test-api-key'
      }
    } as unknown as FirebaseApp;
    mockAttributesStore = new AttributesStore({
      projectId: 'test-project',
      appId: 'test-app-id'
    });
    mockTelemetryStore = new TelemetryStore();
    mockSpan = {
      name: 'test-span',
      kind: 0,
      spanContext: () => ({
        traceId: '00000000000000000000000000000001',
        spanId: '0000000000000002',
        traceFlags: 1
      }),
      startTime: [0, 0],
      endTime: [1, 0],
      attributes: {},
      links: [],
      events: [],
      status: { code: 0 },
      resource: resourceFromAttributes({}),
      instrumentationScope: { name: 'test-scope', version: '1.0.0' },
      setAttributes: (attrs: Record<string, any>) => {
        Object.assign(mockSpan.attributes, attrs);
      }
    } as any;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should return a default tracing provider when running in a server/Node environment', () => {
    if (typeof window !== 'undefined') {
      return;
    }
    const mockCrashlyticsOptions = {} as CrashlyticsOptions;
    const { tracingProvider: provider } = createTracingProvider(
      mockApp,
      mockCrashlyticsOptions,
      mockAttributesStore,
      mockTelemetryStore
    );
    expect(provider).toBe(trace.getTracerProvider());
  });

  it('should register the TracerProvider globally with a W3CTraceContextPropagator', () => {
    if (typeof window === 'undefined') {
      return;
    }

    const setGlobalTracerProviderSpy = vi.spyOn(
      trace,
      'setGlobalTracerProvider'
    );
    const setGlobalPropagatorSpy = vi.spyOn(propagation, 'setGlobalPropagator');
    const setGlobalContextManagerSpy = vi.spyOn(
      context,
      'setGlobalContextManager'
    );

    const mockCrashlyticsOptions = {
      endpointUrl: 'http://localhost:4318'
    } as CrashlyticsOptions;

    const { tracingProvider: provider } = createTracingProvider(
      mockApp,
      mockCrashlyticsOptions,
      mockAttributesStore,
      mockTelemetryStore
    );

    expect(setGlobalTracerProviderSpy).toHaveBeenCalledTimes(1);
    expect(setGlobalTracerProviderSpy).toHaveBeenCalledWith(provider);

    expect(setGlobalPropagatorSpy).toHaveBeenCalledTimes(1);
    const propagator = setGlobalPropagatorSpy.mock.calls[0][0];
    expect(propagator).toBeTruthy();
    expect(propagator).toBeInstanceOf(CompositePropagator);

    expect(setGlobalContextManagerSpy).toHaveBeenCalledTimes(1);
    expect(setGlobalContextManagerSpy.mock.calls[0][0]).toBeInstanceOf(
      StackContextManager
    );

    // Verify that the registered propagator is a W3C trace context propagator
    // by checking that it injects a W3C spec-compliant 'traceparent' header.
    const spanContext = {
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      traceFlags: 1
    };
    const testContext = trace.setSpanContext(context.active(), spanContext);
    const carrier: Record<string, string> = {};
    const setter = {
      set: (c: any, k: string, v: string) => {
        c[k] = v;
      }
    };

    propagator!.inject(testContext, carrier, setter);

    expect(carrier['traceparent']).toBe(
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    );
    expect(provider).toBeTruthy();
  });

  it('should initialize TracerProvider with FirebaseAttributesSpanProcessor and OnErrorSpanProcessor', () => {
    if (typeof window === 'undefined') {
      return;
    }

    const onStartSpy = vi.spyOn(
      FirebaseAttributesSpanProcessor.prototype,
      'onStart'
    );
    const attributesOnEndSpy = vi.spyOn(
      FirebaseAttributesSpanProcessor.prototype,
      'onEnd'
    );
    const onErrorOnEndSpy = vi.spyOn(OnErrorSpanProcessor.prototype, 'onEnd');

    const testTelemetryStore = new TelemetryStore();
    const { tracingProvider } = createTracingProvider(
      mockApp,
      {},
      new AttributesStore({ projectId: 'test-project', appId: 'test-app' }),
      testTelemetryStore
    );

    const tracer = tracingProvider.getTracer('test-tracer');
    const span = tracer.startSpan('root-span');
    span.end();

    expect(onStartSpy).toHaveBeenCalled();
    expect(attributesOnEndSpy).toHaveBeenCalled();
    expect(onErrorOnEndSpy).toHaveBeenCalled();
    expect(attributesOnEndSpy.mock.invocationCallOrder[0]).toBeLessThan(
      onErrorOnEndSpy.mock.invocationCallOrder[0]
    );
  });

  it('should register FetchInstrumentation with appropriate config', () => {
    if (typeof window === 'undefined') {
      return;
    }

    const fetchInstrumentationSpy = vi.spyOn(
      FetchInstrumentation.prototype,
      'setConfig'
    );

    const mockCrashlyticsOptions = {
      endpointUrl: 'https://my-custom-endpoint.url'
    } as CrashlyticsOptions;

    createTracingProvider(
      mockApp,
      mockCrashlyticsOptions,
      mockAttributesStore,
      mockTelemetryStore
    );

    expect(fetchInstrumentationSpy).toHaveBeenCalled();
    const fetchConfig = fetchInstrumentationSpy.mock.calls[
      fetchInstrumentationSpy.mock.calls.length - 1
    ][0] as any;
    expect(Array.isArray(fetchConfig.ignoreUrls)).toBe(true);
    expect(fetchConfig.ignoreUrls).toHaveLength(2);

    const fetchPatterns = fetchConfig.ignoreUrls.map((r: RegExp) => r.source);
    expect(fetchPatterns).toContain('^https:\\/\\/my-custom-endpoint\\.url');
    expect(
      fetchConfig.ignoreUrls[0].test('https://my-custom-endpoint.url/v1/traces')
    ).toBe(true);
    expect(
      fetchConfig.ignoreUrls[0].test(
        'https://other.com?url=https://my-custom-endpoint.url'
      )
    ).toBe(false);
    // The SDK's own GetClientConfig request is ignored too, so the config fetch never produces a span.
    expect(
      fetchConfig.ignoreUrls[1].test(
        'https://firebasetelemetry.googleapis.com/v1alpha/projects/test-project/locations/global/apps/test-app-id/clientConfig'
      )
    ).toBe(true);
    expect(
      fetchConfig.ignoreUrls[1].test(
        'https://other.com?url=https://firebasetelemetry.googleapis.com'
      )
    ).toBe(false);
  });

  it('should register XMLHttpRequestInstrumentation with appropriate config', () => {
    if (typeof window === 'undefined') {
      return;
    }

    const xhrInstrumentationSpy = vi.spyOn(
      XMLHttpRequestInstrumentation.prototype,
      'setConfig'
    );

    const mockCrashlyticsOptions = {
      endpointUrl: 'https://my-custom-endpoint.url'
    } as CrashlyticsOptions;

    createTracingProvider(
      mockApp,
      mockCrashlyticsOptions,
      mockAttributesStore,
      mockTelemetryStore
    );

    expect(xhrInstrumentationSpy).toHaveBeenCalled();
    const xhrConfig = xhrInstrumentationSpy.mock.calls[
      xhrInstrumentationSpy.mock.calls.length - 1
    ][0] as any;
    expect(Array.isArray(xhrConfig.ignoreUrls)).toBe(true);
    expect(xhrConfig.ignoreUrls).toHaveLength(2);

    const xhrPatterns = xhrConfig.ignoreUrls.map((r: RegExp) => r.source);
    expect(xhrPatterns).toContain('^https:\\/\\/my-custom-endpoint\\.url');
    expect(
      xhrConfig.ignoreUrls[0].test('https://my-custom-endpoint.url/v1/traces')
    ).toBe(true);
    expect(
      xhrConfig.ignoreUrls[0].test(
        'https://other.com?url=https://my-custom-endpoint.url'
      )
    ).toBe(false);
    expect(
      xhrConfig.ignoreUrls[1].test(
        'https://firebasetelemetry.googleapis.com/v1alpha/projects/test-project/locations/global/apps/test-app-id/clientConfig'
      )
    ).toBe(true);
    expect(
      xhrConfig.ignoreUrls[1].test(
        'https://other.com?url=https://firebasetelemetry.googleapis.com'
      )
    ).toBe(false);
  });

  it('should register DocumentLoadInstrumentation with appropriate config', () => {
    if (typeof window === 'undefined') {
      return;
    }

    const documentLoadInstrumentationSpy = vi.spyOn(
      DocumentLoadInstrumentation.prototype,
      'setConfig'
    );

    createTracingProvider(mockApp, {}, mockAttributesStore, mockTelemetryStore);

    expect(documentLoadInstrumentationSpy).toHaveBeenCalled();
    const documentLoadConfig = documentLoadInstrumentationSpy.mock.calls[
      documentLoadInstrumentationSpy.mock.calls.length - 1
    ][0] as any;
    expect(documentLoadConfig).toEqual({});
  });

  it('should populate resource attributes with gcp.firebase.domain, gcp.project_id, and gcp.firebase.app_id', () => {
    if (typeof window === 'undefined') {
      return;
    }
    const { tracingProvider: provider } = createTracingProvider(
      mockApp,
      {},
      mockAttributesStore,
      mockTelemetryStore
    );
    const attributes = (provider as any)._resource.attributes;
    expect(attributes).toMatchObject({
      'gcp.firebase.domain': window.location.hostname,
      'gcp.project_id': 'test-project',
      'gcp.firebase.app_id': 'test-app-id'
    });
    expect(attributes).not.toHaveProperty('cloud.region');
  });

  it('should omit gcp.project_id and gcp.firebase.app_id when undefined in app options', () => {
    if (typeof window === 'undefined') {
      return;
    }
    const emptyApp = {
      options: {}
    } as unknown as FirebaseApp;
    const { tracingProvider: provider } = createTracingProvider(
      emptyApp,
      {},
      mockAttributesStore,
      mockTelemetryStore
    );
    const attributes = (provider as any)._resource.attributes;
    expect(attributes).not.toHaveProperty('gcp.project_id');
    expect(attributes).not.toHaveProperty('gcp.firebase.app_id');
  });

  it('should populate cloud.region resource attribute when a regional location is configured', () => {
    if (typeof window === 'undefined') {
      return;
    }
    const { tracingProvider: provider } = createTracingProvider(
      mockApp,
      { region: 'us-east5' },
      mockAttributesStore,
      mockTelemetryStore
    );
    const attributes = (provider as any)._resource.attributes;
    expect(attributes).toMatchObject({
      'gcp.firebase.domain': window.location.hostname,
      'gcp.project_id': 'test-project',
      'gcp.firebase.app_id': 'test-app-id',
      'cloud.region': 'us-east5'
    });
  });

  it('should configure OTLPTraceExporter with global clienttelemetry /v1/traces endpoint by default', async () => {
    if (typeof window === 'undefined') {
      return;
    }
    const fetchStub = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));
    try {
      const mockAppCheckProvider = {
        getImmediate: () => ({
          getToken: async () => ({ token: 'test-appcheck-token' })
        }),
        get: async () => ({
          getToken: async () => ({ token: 'test-appcheck-token' })
        })
      } as unknown as Provider<AppCheckInternalComponentName>;
      const { onErrorSpanProcessor } = createTracingProvider(
        mockApp,
        {},
        mockAttributesStore,
        mockTelemetryStore,
        [new AppCheckProvider(mockAppCheckProvider)]
      );
      const exporter = (onErrorSpanProcessor as any)._exporter;
      await new Promise<void>((resolve, reject) => {
        exporter.export([mockSpan], (res: any) => {
          if (res.code === 0) {
            resolve();
          } else {
            reject(res.error || new Error('Export failed'));
          }
        });
      });
      expect(fetchStub).toHaveBeenCalled();
      expect(fetchStub.mock.calls[0][0]).toBe(
        'https://clienttelemetry.googleapis.com/v1/traces'
      );
      const headers = (fetchStub.mock.calls[0][1] as RequestInit)
        .headers as Headers;
      expect(headers.get('X-Goog-Api-Key')).toBe('test-api-key');
      expect(headers.get('X-Firebase-AppCheck')).toBe('test-appcheck-token');
    } finally {
      fetchStub.mockRestore();
    }
  });

  it('should configure OTLPTraceExporter with regional REP clienttelemetry /v1/traces endpoint when region is set', async () => {
    if (typeof window === 'undefined') {
      return;
    }
    const fetchStub = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));
    try {
      const { onErrorSpanProcessor } = createTracingProvider(
        mockApp,
        { region: 'us-east5' },
        mockAttributesStore,
        mockTelemetryStore
      );
      const exporter = (onErrorSpanProcessor as any)._exporter;
      await new Promise<void>((resolve, reject) => {
        exporter.export([mockSpan], (res: any) => {
          if (res.code === 0) {
            resolve();
          } else {
            reject(res.error || new Error('Export failed'));
          }
        });
      });
      expect(fetchStub).toHaveBeenCalled();
      expect(fetchStub.mock.calls[0][0]).toBe(
        'https://clienttelemetry.us-east5.rep.googleapis.com/v1/traces'
      );
    } finally {
      fetchStub.mockRestore();
    }
  });

  describe('OTLPTraceExporter', () => {
    let fetchStub: MockInstance;

    beforeEach(() => {
      fetchStub = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('test response', { status: 200 }));
    });

    it('should attach dynamic headers to the export request', async () => {
      const mockHeaderProvider = {
        getHeader: vi
          .fn()
          .mockResolvedValue(['X-My-Dynamic-Header', 'dynamic-value'])
      };

      const exporter = new OTLPTraceExporter({ url: 'http://localhost' }, [
        mockHeaderProvider
      ]);

      await new Promise<void>((resolve, reject) => {
        exporter
          .export([mockSpan], res => {
            if (res.code === 0) {
              resolve();
            } else {
              reject(res.error || new Error('Export failed'));
            }
          })
          .catch(reject);
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const fetchOptions = fetchStub.mock.calls[0][1] as any;
      const requestHeaders = fetchOptions.headers as any;
      expect(requestHeaders.get('X-My-Dynamic-Header')).toBe('dynamic-value');
    });

    it('should inject the installation id attribute into exported spans', async () => {
      const mockAttributesStore = {
        getInstallationIdAttribute: vi.fn().mockResolvedValue({
          'installation_id_key': 'installation_id_value'
        })
      } as unknown as AttributesStore;

      const exporter = new OTLPTraceExporter(
        { url: 'http://localhost' },
        [],
        mockAttributesStore
      );

      await new Promise<void>((resolve, reject) => {
        exporter
          .export([mockSpan], res => {
            if (res.code === 0) {
              resolve();
            } else {
              reject(res.error || new Error('Export failed'));
            }
          })
          .catch(reject);
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const fetchOptions = fetchStub.mock.calls[0][1] as any;
      const requestBodyUint8 = fetchOptions.body;

      // Decode and parse request body
      const decodedString = new TextDecoder().decode(requestBodyUint8);
      const json = JSON.parse(decodedString);

      const spans = json.resourceSpans[0].scopeSpans[0].spans;
      const spanAttributes = spans[0].attributes || [];

      const dynamicAttr = spanAttributes.find(
        (a: any) => a.key === 'installation_id_key'
      );
      expect(dynamicAttr).toBeTruthy();
      expect(dynamicAttr.value.stringValue).toBe('installation_id_value');
    });

    function createSampler(
      decision: Partial<SamplingDecision>
    ): SessionSampler {
      const fullDecision: SamplingDecision = {
        sessionId: 'session-1',
        sampled: true,
        samplingRate: 1,
        ...decision
      };
      return {
        getDecision: vi.fn().mockReturnValue(fullDecision),
        // The real implementation, run against the fake decision above.
        applySampling: SessionSampler.prototype.applySampling
      } as unknown as SessionSampler;
    }

    function exportSpans(exporter: OTLPTraceExporter): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        exporter
          .export([mockSpan], res => {
            if (res.code === 0) {
              resolve();
            } else {
              reject(res.error || new Error('Export failed'));
            }
          })
          .catch(reject);
      });
    }

    it('should stamp session.sampling.rate on exported spans of a sampled session', async () => {
      const sampler = createSampler({ sampled: true, samplingRate: 0.3 });
      const exporter = new OTLPTraceExporter(
        { url: 'http://localhost' },
        [],
        undefined,
        sampler
      );
      await exportSpans(exporter);

      expect(sampler.getDecision).toHaveBeenCalled();
      expect(fetchStub).toHaveBeenCalledTimes(1);
      const body = (fetchStub.mock.calls[0][1] as any).body;
      const json = JSON.parse(new TextDecoder().decode(body));
      const spanAttributes = json.resourceSpans[0].scopeSpans[0].spans[0]
        .attributes as any[];
      const attr = spanAttributes.find(
        a => a.key === ATTR_KEY_SESSION_SAMPLING_RATE
      );
      expect(attr.value).toEqual({ doubleValue: 0.3 });
    });

    it('should drop spans of an unsampled session without a network request', async () => {
      const sampler = createSampler({ sampled: false, samplingRate: 0.3 });
      const exporter = new OTLPTraceExporter(
        { url: 'http://localhost' },
        [],
        undefined,
        sampler
      );
      await exportSpans(exporter);

      expect(sampler.getDecision).toHaveBeenCalled();
      expect(fetchStub).not.toHaveBeenCalled();
    });

    it('should fail the export without a network request when sampling throws', async () => {
      const error = new Error('sampling failed');
      const sampler = createSampler({});
      vi.mocked(sampler.getDecision).mockImplementation(() => {
        throw error;
      });
      const exporter = new OTLPTraceExporter(
        { url: 'http://localhost' },
        [],
        undefined,
        sampler
      );
      const resultCallback = vi.fn();

      // The failure is reported through the callback; export() itself doesn't reject.
      await expect(
        exporter.export([mockSpan], resultCallback)
      ).resolves.toBeUndefined();
      expect(resultCallback).toHaveBeenCalledWith({
        code: ExportResultCode.FAILED,
        error
      });
      expect(fetchStub).not.toHaveBeenCalled();
    });

    it('should filter out clientConfig and OTLP export spans before exporting', async () => {
      const clientConfigSpan = {
        ...mockSpan,
        name: 'resourceFetch',
        attributes: {
          'http.url':
            'https://firebasetelemetry.googleapis.com/v1alpha/projects/test-project/locations/global/apps/test-app-id/clientConfig'
        }
      };
      const otlpExportSpan = {
        ...mockSpan,
        name: 'resourceFetch',
        attributes: {
          'url.full': 'https://clienttelemetry.googleapis.com/v1/logs'
        }
      };
      const appSpan = {
        ...mockSpan,
        name: 'resourceFetch',
        attributes: {
          'url.full': 'https://example.com/app.js'
        }
      };

      const exporter = new OTLPTraceExporter({
        url: 'https://clienttelemetry.googleapis.com/v1/traces'
      });

      await new Promise<void>((resolve, reject) => {
        exporter
          .export([clientConfigSpan, otlpExportSpan, appSpan], res => {
            if (res.code === ExportResultCode.SUCCESS) {
              resolve();
            } else {
              reject(res.error || new Error('Export failed'));
            }
          })
          .catch(reject);
      });

      expect(fetchStub).toHaveBeenCalledTimes(1);
      const body = (fetchStub.mock.calls[0][1] as any).body;
      const json = JSON.parse(new TextDecoder().decode(body));
      const exportedSpans = json.resourceSpans[0].scopeSpans[0].spans as any[];
      expect(exportedSpans).toHaveLength(1);
      expect(exportedSpans[0].attributes).toEqual(
        expect.arrayContaining([
          {
            key: 'url.full',
            value: { stringValue: 'https://example.com/app.js' }
          }
        ])
      );
    });

    it('should skip sampling and network export when all spans are self-referential', async () => {
      const sampler = createSampler({ sampled: true, samplingRate: 0.5 });
      const clientConfigSpan = {
        ...mockSpan,
        name: 'resourceFetch',
        attributes: {
          'url.full':
            'https://firebasetelemetry.us-east5.rep.googleapis.com/v1alpha/projects/test-project/locations/us-east5/apps/test-app-id/clientConfig'
        }
      };
      const exporter = new OTLPTraceExporter(
        { url: 'https://custom-otlp.example.com/v1/traces' },
        [],
        undefined,
        sampler
      );
      const customOtlpSpan = {
        ...mockSpan,
        name: 'resourceFetch',
        attributes: {
          'resource.url': 'https://custom-otlp.example.com/v1/traces'
        }
      };

      const resultCallback = vi.fn();
      await exporter.export([clientConfigSpan, customOtlpSpan], resultCallback);

      expect(resultCallback).toHaveBeenCalledWith({
        code: ExportResultCode.SUCCESS
      });
      expect(sampler.getDecision).not.toHaveBeenCalled();
      expect(fetchStub).not.toHaveBeenCalled();
    });
  });
});
