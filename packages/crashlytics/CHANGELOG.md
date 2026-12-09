# @firebase/crashlytics

## 0.2.1

### Patch Changes

- [`8080b94`](https://github.com/firebase/firebase-js-sdk/commit/8080b94b674931ed5131d7471890a16817298f39) [#10664](https://github.com/firebase/firebase-js-sdk/pull/10664) - Improve collection of app version string for Crashlytics

- [`ef88796`](https://github.com/firebase/firebase-js-sdk/commit/ef887969e32a3ebc52d49f0be1d463748205db04) [#10752](https://github.com/firebase/firebase-js-sdk/pull/10752) - Add client-side session sampling: the SDK fetches the app's telemetry configuration, drops telemetry for unsampled sessions on-device, and stamps `session.sampling.rate` on exported logs and spans.

- [`5b2e788`](https://github.com/firebase/firebase-js-sdk/commit/5b2e788c0207c20540bdd8a2295627d1845e9835) [#10717](https://github.com/firebase/firebase-js-sdk/pull/10717) - Implemented `SpanProcessor` directly in `OnErrorSpanProcessor` instead of extending `BatchSpanProcessor`, removing redundant span queueing and flush timers.

- [`15799da`](https://github.com/firebase/firebase-js-sdk/commit/15799daaa1a95751c5dbbce6a33d6c61f5b53ee8) [#10703](https://github.com/firebase/firebase-js-sdk/pull/10703) - Removed unused `@opentelemetry/exporter-logs-otlp-http` and `@opentelemetry/exporter-trace-otlp-proto` dependencies.

- Updated dependencies [[`0a0f0a7`](https://github.com/firebase/firebase-js-sdk/commit/0a0f0a72fe1e509d29c99f1efbaebf57b81048a4)]:
  - @firebase/util@1.15.4
  - @firebase/installations@0.6.25
  - @firebase/component@0.7.6

## 0.2.0

### Minor Changes

- [`79b89f2`](https://github.com/firebase/firebase-js-sdk/commit/79b89f2939e584da90d3670dc576852fd1a6f4a7) [#10620](https://github.com/firebase/firebase-js-sdk/pull/10620) - Upgraded OpenTelemetry dependencies to 3.x (`@opentelemetry/api` 1.10.0, SDKs 3.1.1, exporters and instrumentations 0.301.2, `@opentelemetry/browser-instrumentation` 0.11.0, `@opentelemetry/instrumentation-document-load` 0.70.0, and `@opentelemetry/semantic-conventions` 1.45.0), removing deprecated `@opentelemetry/api-logs`, `@opentelemetry/sdk-trace-base`, and `@opentelemetry/sdk-trace-web` dependencies, and updated public attribute types (`CrashlyticsOptions.customAttributes`, `log()`, and `recordError()`) to use `Attributes` from `@opentelemetry/api`.

## 0.1.1

### Patch Changes

- [`a61f2f0`](https://github.com/firebase/firebase-js-sdk/commit/a61f2f0de86114b58192d1449ec0183ec3dbeeea) [#10593](https://github.com/firebase/firebase-js-sdk/pull/10593) - Removed debug `console.log` overrides on `OTLPLogExporter.forceFlush()` and `OTLPLogExporter.shutdown()` so that flushing and shutting down the logger provider delegates to `OTLPExporterBase` without logging to the console.

## 0.1.0

### Minor Changes

- [`fe5dd06`](https://github.com/firebase/firebase-js-sdk/commit/fe5dd06c03ad6d5393b01590ec61bdd9be5e2839) [#10548](https://github.com/firebase/firebase-js-sdk/pull/10548) - First release of Crashlytics for public preview
