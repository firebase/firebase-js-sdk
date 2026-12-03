---
'@firebase/auth': minor
'firebase': minor
---

Added a `persistedUserValidation` option to `initializeAuth()` that controls how long initialization waits for the backend to validate a user restored from persistence. `{ mode: 'blocking' }` (default) keeps the current behavior, `{ mode: 'timeout', timeoutMs }` waits up to `timeoutMs` milliseconds, and `{ mode: 'background' }` restores the user immediately. In the non-blocking modes, `onAuthStateChanged()`, `authStateReady()` and products that depend on Auth (such as Firestore's offline cache) no longer wait for the network on start-up, and a disabled or deleted user is signed out once the validation completes. Concurrent refreshes of an expired ID token now share a single token request, while `getIdToken(true)` still starts a new one.
