---
'@firebase/installations': patch
'@firebase/analytics': patch
---

Prevent offline Installations registration from producing an unhandled rejection
while the local entry is saved. Analytics now initializes without an installation
ID when Installations reports that the app is offline.
