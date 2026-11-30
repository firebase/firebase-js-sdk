---
'@firebase/app-check': patch
---

App Check now gives up on a token exchange after 60 seconds, so later token requests can retry without a page reload. `getToken()` rejects with `appCheck/exchange-timeout` when this happens.
