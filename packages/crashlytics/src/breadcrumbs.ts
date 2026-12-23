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

import type { FirebaseApp } from '@firebase/app';
import type { TracerProvider } from '@opentelemetry/api';
import type {
  LoggerProvider,
  LogRecordExporter
} from '@opentelemetry/sdk-logs';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import type { Instrumentation as BrowserInstrumentation } from '@opentelemetry/browser-api';
import type { OnErrorSpanProcessor } from './tracing/on-error-span-processor';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { DocumentLoadInstrumentation } from '@opentelemetry/instrumentation-document-load';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import { NavigationTimingInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/navigation-timing';
import { UserActionInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/user-action';
import { WebVitalsInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/web-vitals';
import {
  BreadcrumbInstrumentation,
  CrashlyticsFeature,
  CrashlyticsOptions
} from './public-types';
import {
  BreadcrumbInstrumentationInternal,
  CrashlyticsFeatureInternal,
  DynamicHeaderProvider,
  NetworkInstrumentationConfig
} from './types';
import { AttributesStore } from './attributes-store';
import { TelemetryStore } from './telemetry-store';
import { OnErrorLogRecordProcessor } from './logging/on-error-log-record-processor';
import type { SessionSampler } from './sampling/session-sampler';
import { createTracingProvider } from './tracing/tracing-provider';
interface TracingRuntime {
  createTracingProvider: typeof createTracingProvider;
  register(instrumentations: Instrumentation[]): void;
  unregisterInstrumentations(): void;
}

/*
 * Tracing instrumentations patch globals (such as fetch and XMLHttpRequest) and report to the
 * global TracerProvider, so tracing lifecycle is tracked in a module-level singleton and only one
 * set of instrumentations is kept registered at a time. The singleton is populated lazily by
 * TracerBreadcrumb so bundlers can tree-shake createTracingProvider and registerInstrumentations
 * when no span instrumentations are imported.
 */
let tracingRuntime: TracingRuntime | undefined;

function registerTracingRuntime(): void {
  if (!tracingRuntime) {
    let activeUnregisterFn: (() => void) | undefined;
    const unregisterInstrumentations = (): void => {
      if (activeUnregisterFn) {
        activeUnregisterFn();
        activeUnregisterFn = undefined;
      }
    };
    tracingRuntime = {
      createTracingProvider,
      register(instrumentations: Instrumentation[]): void {
        unregisterInstrumentations();
        activeUnregisterFn = registerInstrumentations({ instrumentations });
      },
      unregisterInstrumentations
    };
  }
}

class NavigationTimingsBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly name = 'navigationTimings';
  readonly kind = 'logger';

  create(): BrowserInstrumentation {
    return new NavigationTimingInstrumentation();
  }
}

class WebVitalsBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly name = 'webVitals';
  readonly kind = 'logger';

  create(): BrowserInstrumentation {
    return new WebVitalsInstrumentation({
      // TODO: Consider making the raw attribution flag configurable in the future. Some customers
      // may want to disable this for performance or data reasons.
      includeRawAttribution: true
    });
  }
}

class UserActionsBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly name = 'userActions';
  readonly kind = 'logger';

  create(): BrowserInstrumentation {
    return new UserActionInstrumentation({
      autoCapturedActions: ['click']
    });
  }
}

class TracerBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly kind = 'tracer';
  readonly name: string;
  readonly create?: (
    networkInstrumentationConfig?: NetworkInstrumentationConfig
  ) => Instrumentation;

  constructor(
    name: string,
    create: (
      networkInstrumentationConfig?: NetworkInstrumentationConfig
    ) => Instrumentation
  ) {
    this.name = name;
    // Define as non-enumerable so `deepEqual()` in `getCrashlytics()` compares by name and kind
    // rather than closure identity, matching the prototype `create()` on other breadcrumb classes.
    Object.defineProperty(this, 'create', {
      value: create,
      writable: true,
      configurable: true,
      enumerable: false
    });
    registerTracingRuntime();
  }
}

class RouteChangesBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly name = 'routeChanges';
  readonly kind = 'framework';
}

class LifecycleEventsBreadcrumb implements BreadcrumbInstrumentationInternal {
  readonly name = 'lifecycleEvents';
  readonly kind = 'core';
}

class BreadcrumbsFeatureImpl implements CrashlyticsFeatureInternal {
  readonly name = 'breadcrumbs';
  readonly instrumentations: BreadcrumbInstrumentation[];
  readonly redactUrls: boolean;
  private _unregisterLoggerInstrumentationsFn?: () => void;

  constructor(
    instrumentations: BreadcrumbInstrumentation[],
    redactUrls = true
  ) {
    this.instrumentations = instrumentations;
    this.redactUrls = redactUrls;
  }

  createTelemetryStore(): TelemetryStore {
    return new TelemetryStore();
  }

  createLogRecordProcessor(
    exporter: LogRecordExporter,
    telemetryStore: TelemetryStore
  ): OnErrorLogRecordProcessor {
    return new OnErrorLogRecordProcessor(exporter, telemetryStore);
  }

  initializeLoggerInstrumentations(loggerProvider: LoggerProvider): void {
    if (typeof window === 'undefined') {
      return;
    }
    /*
     * Browser instrumentations remain inactive after construction until enable({ loggerProvider })
     * is called, ensuring the loggerProvider is bound before any events (such as already-completed
     * navigation timing in SSR frameworks like Next.js) are emitted.
     */
    const instrumentations =
      this.createInstrumentations<BrowserInstrumentation>('logger');

    if (this._unregisterLoggerInstrumentationsFn) {
      this._unregisterLoggerInstrumentationsFn();
    }

    for (const instrumentation of instrumentations) {
      instrumentation.enable({ loggerProvider });
    }

    const unregister = (): void => {
      for (const instrumentation of instrumentations) {
        instrumentation.disable();
      }
    };

    // Define as non-enumerable to exempt this function from the `deepEqual(options1, options2)`
    // check in `getCrashlytics()`.
    Object.defineProperty(this, '_unregisterLoggerInstrumentationsFn', {
      value: unregister,
      writable: true,
      configurable: true,
      enumerable: false
    });
  }

  initializeTracingInstrumentations(
    networkInstrumentationConfig: NetworkInstrumentationConfig
  ): void {
    if (
      typeof window === 'undefined' ||
      !this.hasTracerInstrumentation() ||
      !tracingRuntime
    ) {
      return;
    }

    tracingRuntime.register(
      this.createInstrumentations<Instrumentation>(
        'tracer',
        networkInstrumentationConfig
      )
    );
  }

  createTracingProvider(
    app: FirebaseApp,
    crashlyticsOptions: CrashlyticsOptions,
    attributesStore: AttributesStore,
    telemetryStore: TelemetryStore,
    dynamicHeaderProviders: DynamicHeaderProvider[] = [],
    sessionSampler?: SessionSampler
  ): {
    tracingProvider: TracerProvider | null;
    onErrorSpanProcessor?: OnErrorSpanProcessor;
  } {
    if (!this.hasTracerInstrumentation() || !tracingRuntime) {
      return { tracingProvider: null, onErrorSpanProcessor: undefined };
    }
    return tracingRuntime.createTracingProvider(
      app,
      crashlyticsOptions,
      attributesStore,
      telemetryStore,
      dynamicHeaderProviders,
      sessionSampler
    );
  }

  unregisterInstrumentations(): void {
    if (this._unregisterLoggerInstrumentationsFn) {
      this._unregisterLoggerInstrumentationsFn();
      this._unregisterLoggerInstrumentationsFn = undefined;
    }
    tracingRuntime?.unregisterInstrumentations();
  }

  private hasTracerInstrumentation(): boolean {
    return (this.instrumentations as BreadcrumbInstrumentationInternal[]).some(
      instrumentation => instrumentation.kind === 'tracer'
    );
  }

  private createInstrumentations<T>(
    kind: 'logger' | 'tracer',
    networkInstrumentationConfig?: NetworkInstrumentationConfig
  ): T[] {
    const created: T[] = [];
    for (const instrumentation of this
      .instrumentations as BreadcrumbInstrumentationInternal[]) {
      if (instrumentation.kind === kind && instrumentation.create) {
        created.push(instrumentation.create(networkInstrumentationConfig) as T);
      }
    }
    return created;
  }
}

/**
 * <b>(EXPERIMENTAL)</b> Enables Crashlytics breadcrumb and trace telemetry collection when passed in
 * {@link CrashlyticsOptions.features}. The `capture` option selects which instrumentations
 * Crashlytics runs automatically, such as OpenTelemetry spans (Fetch, XMLHttpRequest, and Document
 * Load) and breadcrumb logs (navigation events, Web Vitals, user actions, and visibility lifecycle
 * events). Captured telemetry is buffered in memory and exported when an error occurs. Pass
 * {@link all | all()} to enable all instrumentations, or `[]` to buffer only custom logs without
 * automatic instrumentations. Only the instrumentations that are imported are included in the
 * application bundle.
 *
 * @example
 * ```ts
 * import {
 *   getCrashlytics,
 *   breadcrumbs,
 *   webVitals,
 *   fetchRequests
 * } from 'firebase/crashlytics';
 *
 * const crashlytics = getCrashlytics(app, {
 *   features: [breadcrumbs({ capture: [webVitals(), fetchRequests()] })]
 * });
 * ```
 *
 * @param options - Configuration for the breadcrumbs feature. `capture` is the list of
 * instrumentations to enable. Set `redactUrls` to `false` to disable stripping query strings and
 * fragments from captured URLs (defaults to `true`).
 *
 * @public
 */
export function breadcrumbs(options: {
  capture: BreadcrumbInstrumentation[];
  redactUrls?: boolean;
}): CrashlyticsFeature {
  if (!options || !Array.isArray(options.capture)) {
    throw new Error(
      'breadcrumbs() requires a `capture` array (e.g. breadcrumbs({ capture: all() }))'
    );
  }
  // Ignore falsy or invalid entries and keep only the first instrumentation of each name
  // (enabling the same instrumentation twice would record its telemetry twice). Sort by name so
  // `deepEqual` in `getCrashlytics()` treats the same capture set as equal regardless of order.
  const seen = new Set<string>();
  const instrumentations = options.capture
    .filter(instrumentation => {
      if (!instrumentation || typeof instrumentation !== 'object') {
        return false;
      }
      const name = (
        instrumentation as Partial<BreadcrumbInstrumentationInternal>
      ).name;
      if (!name || seen.has(name)) {
        return false;
      }
      seen.add(name);
      return true;
    })
    .sort((a, b) => {
      const nameA = (a as BreadcrumbInstrumentationInternal).name;
      const nameB = (b as BreadcrumbInstrumentationInternal).name;
      if (nameA < nameB) {
        return -1;
      }
      if (nameA > nameB) {
        return 1;
      }
      return 0;
    });
  return new BreadcrumbsFeatureImpl(
    instrumentations,
    options.redactUrls ?? true
  );
}

/**
 * <b>(EXPERIMENTAL)</b> Returns every available breadcrumb instrumentation, for use as the `capture`
 * option of {@link breadcrumbs}. Using this includes all instrumentations in the application bundle.
 *
 * @example
 * ```ts
 * import {
 *   getCrashlytics,
 *   breadcrumbs,
 *   all
 * } from 'firebase/crashlytics';
 *
 * const crashlytics = getCrashlytics(app, {
 *   features: [breadcrumbs({ capture: all() })]
 * });
 * ```
 *
 * @public
 */
export function all(): BreadcrumbInstrumentation[] {
  return [
    navigationTimings(),
    webVitals(),
    userActions(),
    fetchRequests(),
    xhrRequests(),
    documentLoads(),
    routeChanges(),
    lifecycleEvents()
  ];
}

/**
 * <b>(EXPERIMENTAL)</b> Captures browser navigation timing for page loads as breadcrumb logs.
 *
 * @public
 */
export function navigationTimings(): BreadcrumbInstrumentation {
  return new NavigationTimingsBreadcrumb();
}

/**
 * <b>(EXPERIMENTAL)</b> Captures Core Web Vitals as breadcrumb logs.
 *
 * @public
 */
export function webVitals(): BreadcrumbInstrumentation {
  return new WebVitalsBreadcrumb();
}

/**
 * <b>(EXPERIMENTAL)</b> Captures user actions (clicks) as breadcrumb logs.
 *
 * @public
 */
export function userActions(): BreadcrumbInstrumentation {
  return new UserActionsBreadcrumb();
}

/**
 * <b>(EXPERIMENTAL)</b> Captures `fetch` requests as spans.
 *
 * @public
 */
export function fetchRequests(): BreadcrumbInstrumentation {
  return new TracerBreadcrumb(
    'fetchRequests',
    config => new FetchInstrumentation(config)
  );
}

/**
 * <b>(EXPERIMENTAL)</b> Captures `XMLHttpRequest` requests as spans.
 *
 * @public
 */
export function xhrRequests(): BreadcrumbInstrumentation {
  return new TracerBreadcrumb(
    'xhrRequests',
    config => new XMLHttpRequestInstrumentation(config)
  );
}

/**
 * <b>(EXPERIMENTAL)</b> Captures document load timing as spans.
 *
 * @public
 */
export function documentLoads(): BreadcrumbInstrumentation {
  return new TracerBreadcrumb(
    'documentLoads',
    () => new DocumentLoadInstrumentation()
  );
}

/**
 * <b>(EXPERIMENTAL)</b> Captures route changes (navigation events) as breadcrumb logs. This requires
 * one of the Crashlytics framework integrations (React Router, Next.js, or Angular) to report
 * navigations.
 *
 * @public
 */
export function routeChanges(): BreadcrumbInstrumentation {
  return new RouteChangesBreadcrumb();
}

/**
 * <b>(EXPERIMENTAL)</b> Captures page lifecycle events (the page moving to the foreground or the
 * background) as breadcrumb logs.
 *
 * @public
 */
export function lifecycleEvents(): BreadcrumbInstrumentation {
  return new LifecycleEventsBreadcrumb();
}
