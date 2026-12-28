---
'@firebase/auth': patch
---

Allow more time for IndexedDB user saves on slow devices so that sign-in and profile updates do not fail prematurely with `DB_TIMEOUT`. Reads, availability probes and sign-out retain their existing timeouts.
