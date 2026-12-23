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
  LoggerProvider,
  BatchLogRecordProcessor,
  BatchLogRecordProcessorOptions,
  ReadableLogRecord,
  LogRecordExporter,
  LogRecordProcessor
} from '@opentelemetry/sdk-logs';
import { logs } from '@opentelemetry/api';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  JsonLogsSerializer,
  LogsExporterMetricsHelper
} from '@opentelemetry/otlp-transformer';
import type { OTLPExporterConfigBase } from '@opentelemetry/otlp-exporter-base';
import {
  ExporterMetrics,
  OTLPExporterBase,
  createOtlpNetworkExportDelegate
} from '@opentelemetry/otlp-exporter-base';
import { FetchTransport } from '../fetch-transport';
import { DynamicHeaderProvider } from '../types';
import { FirebaseApp } from '@firebase/app';
import { ExportResult, ExportResultCode } from '@opentelemetry/core';
import { CrashlyticsOptions } from '../public-types';
import { DEFAULT_REGION, RESOURCE_ATTRIBUTE_KEYS } from '../constants';
import { AttributesStore } from '../attributes-store';
import type { OnErrorLogRecordProcessor } from './on-error-log-record-processor';
import type { TelemetryStore } from '../telemetry-store';
import { FirebaseAttributesLogProcessor } from './attributes-log-processor';
import type { SessionSampler } from '../sampling/session-sampler';
import {
  getBreadcrumbsFeature,
  getOtlpExportEndpointUrl,
  isClientConfigUrl,
  isOtlpExportUrl
} from '../helpers';

/**
 * Result returned by {@link createLoggerProvider}.
 *
 * @internal
 */
export interface LoggerProviderResult {
  loggerProvider: LoggerProvider;
  onErrorLogRecordProcessor?: OnErrorLogRecordProcessor;
}

/**
 * Create a logger provider for the current execution environment.
 *
 * @internal
 */
export function createLoggerProvider(
  app: FirebaseApp,
  crashlyticsOptions: CrashlyticsOptions = {},
  attributesStore: AttributesStore,
  telemetryStore?: TelemetryStore,
  dynamicHeaderProviders: DynamicHeaderProvider[] = [],
  sessionSampler?: SessionSampler
): LoggerProviderResult {
  const endpointUrl = getOtlpExportEndpointUrl(crashlyticsOptions);

  const { projectId, appId, apiKey } = app.options;
  const region = crashlyticsOptions.region || DEFAULT_REGION;
  const otlpEndpoint = `${endpointUrl}/v1/logs`;

  const resourceAttributes: Record<string, string> = {
    [ATTR_SERVICE_NAME]: 'firebase_telemetry_service'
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

  const logExporter = new OTLPLogExporter(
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

  let onErrorLogRecordProcessor: OnErrorLogRecordProcessor | undefined;
  const breadcrumbsFeature = getBreadcrumbsFeature(crashlyticsOptions);
  const redactUrls = breadcrumbsFeature?.redactUrls ?? true;
  const processors: LogRecordProcessor[] = [
    new FirebaseAttributesLogProcessor(attributesStore, projectId, redactUrls)
  ];

  if (breadcrumbsFeature) {
    onErrorLogRecordProcessor = breadcrumbsFeature.createLogRecordProcessor(
      logExporter,
      telemetryStore ?? breadcrumbsFeature.createTelemetryStore()
    );
    processors.push(onErrorLogRecordProcessor);
  } else {
    processors.push(
      new BatchLogRecordProcessor({
        exporter: logExporter,
        disableAutoFlushOnDocumentHide: true
      } as BatchLogRecordProcessorOptions)
    );
  }

  const loggerProvider = new LoggerProvider({
    resource,
    processors,
    logRecordLimits: {}
  });

  if (crashlyticsOptions.registerGlobalLoggerProvider) {
    logs.setGlobalLoggerProvider(loggerProvider);
  }

  if (breadcrumbsFeature && typeof window !== 'undefined') {
    breadcrumbsFeature.initializeLoggerInstrumentations(loggerProvider);
  }

  return { loggerProvider, onErrorLogRecordProcessor };
}

/**
 * OTLP exporter that uses custom FetchTransport, applies the session sampling decision and
 * resolves async attributes.
 */
class OTLPLogExporter
  extends OTLPExporterBase<ReadableLogRecord[]>
  implements LogRecordExporter
{
  private endpointUrl?: string;

  constructor(
    config: OTLPExporterConfigBase = {},
    dynamicHeaderProviders: DynamicHeaderProvider[] = [],
    private attributesStore: AttributesStore,
    private sessionSampler?: SessionSampler
  ) {
    super(
      createOtlpNetworkExportDelegate(
        {
          timeoutMillis: 10000,
          concurrencyLimit: 5,
          compression: 'none'
        },
        JsonLogsSerializer,
        new ExporterMetrics({
          componentType: 'otlp_http_log_exporter',
          metricsHelper: LogsExporterMetricsHelper,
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
    logsToExport: ReadableLogRecord[],
    resultCallback: (result: ExportResult) => void
  ): Promise<void> {
    const filteredLogs = logsToExport.filter(log => {
      const url =
        log.attributes?.['url.full'] ||
        log.attributes?.['http.url'] ||
        log.attributes?.['resource.url'];
      return !isOtlpExportUrl(url, this.endpointUrl) && !isClientConfigUrl(url);
    });

    if (filteredLogs.length === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS });
      return;
    }

    // Session sampling: the decision is made at the first export attempt of the session. Logs of
    // unsampled sessions are dropped here, before any network transmission.
    try {
      if (
        this.sessionSampler &&
        !this.sessionSampler.applySampling(filteredLogs)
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
      await this.attributesStore.getInstallationIdAttribute();

    if (installationIdAttribute) {
      filteredLogs.forEach(log => {
        Object.assign(log.attributes, installationIdAttribute);
      });
    }
    super.export(filteredLogs, resultCallback);
  }
}
