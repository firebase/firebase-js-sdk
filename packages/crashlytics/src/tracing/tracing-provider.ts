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

import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  CompositePropagator,
  W3CTraceContextPropagator,
  ExportResult,
  ExportResultCode
} from '@opentelemetry/core';
import {
  context,
  propagation,
  TracerProvider,
  trace
} from '@opentelemetry/api';
import {
  ReadableSpan,
  SpanExporter,
  StackContextManager,
  TracerProvider as SdkTracerProvider
} from '@opentelemetry/sdk-trace';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { DocumentLoadInstrumentation } from '@opentelemetry/instrumentation-document-load';
import {
  ExporterMetrics,
  OTLPExporterBase,
  OTLPExporterConfigBase,
  createOtlpNetworkExportDelegate
} from '@opentelemetry/otlp-exporter-base';
import { DynamicHeaderProvider } from '../types';
import { FirebaseApp } from '@firebase/app';
import { AttributesStore } from '../attributes-store';
import { TelemetryStore } from '../telemetry-store';
import { OnErrorSpanProcessor } from './on-error-span-processor';
import { FirebaseAttributesSpanProcessor } from './attributes-span-processor';
import {
  JsonTraceSerializer,
  TraceExporterMetricsHelper
} from '@opentelemetry/otlp-transformer';
import { FetchTransport } from '../fetch-transport';
import {
  DEFAULT_REGION,
  GCP_FIREBASE_DOMAIN,
  RESOURCE_ATTRIBUTE_KEYS
} from '../constants';
import { CrashlyticsOptions } from '../public-types';
import {
  getClientConfigUrl,
  getOtlpExportEndpointUrl,
  isClientConfigUrl,
  isOtlpExportUrl
} from '../helpers';
import type { SessionSampler } from '../sampling/session-sampler';

let unregisterInstrumentations: (() => void) | undefined;

/**
 * Result returned by {@link createTracingProvider}.
 *
 * @internal
 */
export interface TracingProviderResult {
  tracingProvider: TracerProvider;
  onErrorSpanProcessor?: OnErrorSpanProcessor;
}

/**
 * Create a tracing provider for the current execution environment.
 *
 * @internal
 */
export function createTracingProvider(
  app: FirebaseApp,
  crashlyticsOptions: CrashlyticsOptions,
  attributesStore: AttributesStore,
  telemetryStore: TelemetryStore,
  dynamicHeaderProviders: DynamicHeaderProvider[] = [],
  sessionSampler?: SessionSampler
): TracingProviderResult {
  if (typeof window === 'undefined') {
    return { tracingProvider: trace.getTracerProvider() };
  }
  const endpointUrl = getOtlpExportEndpointUrl(crashlyticsOptions);

  const { projectId, appId, apiKey } = app.options;
  const region = crashlyticsOptions.region || DEFAULT_REGION;

  const resourceAttributes: Record<string, string> = {
    [GCP_FIREBASE_DOMAIN]: window.location.hostname
  };
  if (projectId) {
    resourceAttributes[RESOURCE_ATTRIBUTE_KEYS.GCP_PROJECT_ID] = projectId;
  }
  if (appId) {
    resourceAttributes[RESOURCE_ATTRIBUTE_KEYS.GCP_FIREBASE_APP_ID] = appId;
  }
  if (region !== DEFAULT_REGION) {
    resourceAttributes[RESOURCE_ATTRIBUTE_KEYS.CLOUD_REGION] = region;
  }
  const resource = resourceFromAttributes(resourceAttributes);

  const otlpEndpoint = `${endpointUrl}/v1/traces`;
  const traceExporter = new OTLPTraceExporter(
    {
      url: otlpEndpoint,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-Goog-Api-Key': apiKey } : {})
      }
    },
    dynamicHeaderProviders,
    attributesStore,
    sessionSampler
  );

  const onErrorSpanProcessor = new OnErrorSpanProcessor(
    traceExporter,
    telemetryStore
  );

  const tracingProvider = new SdkTracerProvider({
    resource,
    spanProcessors: [
      new FirebaseAttributesSpanProcessor(attributesStore),
      onErrorSpanProcessor
    ]
  });

  trace.setGlobalTracerProvider(tracingProvider);
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator()]
    })
  );
  const contextManager = new StackContextManager();
  contextManager.enable();
  context.setGlobalContextManager(contextManager);

  /* We must clean url before a regex match in the cases of special characters changing matched url.
     Ex: https://api.example.com/traces?version=1
     '.' -> matches any character so https://api-example.com/traces?version=1 will be ignored too
     `?` -> makes the `s` optional so https://api.example.com/traceversion=1 will be ignored too
     Anchor with `^` so only requests actually targeting the endpoint are ignored.
  */
  const escapeRegExp = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleanedRegexEndpointUrl = `^${escapeRegExp(endpointUrl)}`;
  // Also ignore the SDK's own GetClientConfig request, so the config fetch never produces a span.
  const clientConfigUrl = getClientConfigUrl(app.options, crashlyticsOptions);

  const networkInstrumentationConfig = {
    ignoreUrls: [
      new RegExp(cleanedRegexEndpointUrl),
      ...(clientConfigUrl
        ? [new RegExp(`^${escapeRegExp(clientConfigUrl)}`)]
        : [])
    ]
  };

  if (unregisterInstrumentations) {
    unregisterInstrumentations();
  }

  unregisterInstrumentations = registerInstrumentations({
    instrumentations: [
      new FetchInstrumentation(networkInstrumentationConfig),
      new XMLHttpRequestInstrumentation(networkInstrumentationConfig),
      new DocumentLoadInstrumentation()
    ]
  });

  return { tracingProvider, onErrorSpanProcessor };
}

/** @internal */
export class OTLPTraceExporter
  extends OTLPExporterBase<ReadableSpan[]>
  implements SpanExporter
{
  private readonly endpointUrl?: string;

  constructor(
    config: OTLPExporterConfigBase = {},
    dynamicHeaderProviders: DynamicHeaderProvider[] = [],
    private attributesStore?: AttributesStore,
    private sessionSampler?: SessionSampler
  ) {
    super(
      createOtlpNetworkExportDelegate(
        {
          timeoutMillis: 10000,
          concurrencyLimit: 5,
          compression: 'none'
        },
        JsonTraceSerializer,
        new ExporterMetrics({
          componentType: 'otlp_http_span_exporter',
          metricsHelper: TraceExporterMetricsHelper,
          url: config.url,
          meterProvider: undefined,
          responseAttributesFromError: () => ({})
        }),
        new FetchTransport({
          url: config.url!,
          headers: new Headers(
            typeof config.headers === 'object'
              ? (config.headers as Record<string, string>)
              : {}
          ),
          dynamicHeaderProviders
        })
      )
    );
    this.endpointUrl = config.url;
  }

  override async export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void
  ): Promise<void> {
    const filteredSpans = spans.filter(span => {
      const url =
        span.attributes?.['url.full'] ||
        span.attributes?.['http.url'] ||
        span.attributes?.['resource.url'];
      return !isOtlpExportUrl(url, this.endpointUrl) && !isClientConfigUrl(url);
    });

    if (filteredSpans.length === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS });
      return;
    }

    // Session sampling: drop spans of unsampled sessions before transmission and stamp the
    // session sampling rate on spans of sampled sessions.
    try {
      if (
        this.sessionSampler &&
        !this.sessionSampler.applySampling(filteredSpans)
      ) {
        resultCallback({ code: ExportResultCode.SUCCESS });
        return;
      }
    } catch (error) {
      // The batch processor doesn't await export(), so fail the batch instead of rejecting.
      resultCallback({
        code: ExportResultCode.FAILED,
        error: error instanceof Error ? error : new Error(String(error))
      });
      return;
    }

    const installationIdAttribute =
      await this.attributesStore?.getInstallationIdAttribute();

    if (installationIdAttribute) {
      filteredSpans.forEach(span => {
        Object.assign(span.attributes, installationIdAttribute);
      });
    }
    super.export(filteredSpans, resultCallback);
  }
}

/** @internal */
export function unregisterTracingInstrumentations(): void {
  if (unregisterInstrumentations) {
    unregisterInstrumentations();
    unregisterInstrumentations = undefined;
  }
}
