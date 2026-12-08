---
'@firebase/app-check': minor
'@firebase/app-check-compat': minor
'@firebase/app-check-types': minor
'firebase': minor
---

Added an optional `getLimitedUseToken` method to `CustomProviderOptions` (and the compat `AppCheckProvider` interface) so custom App Check providers can supply tokens suitable for limited-use consumption. When `getLimitedUseToken` is not provided and a limited-use token is requested, `CustomProvider` logs a debug message and falls back to `getToken`.
