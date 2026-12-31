---
'@firebase/performance': patch
---

Fixed an unhandled promise rejection when Performance fails to fetch an Installations auth token, for example when the Installations endpoint is blocked by the network. The failure is still reported to the caller.
