---
'@firebase/app-check': patch
---

Fixed reCAPTCHA initialization hanging permanently when the loader script succeeds (`api.js` / `enterprise.js`) but the second-stage client script fails to load or never invokes `ready()`. Initialization now fails immediately when the injected client script emits an `error` event, or when the 60-second token exchange deadline expires while initialization is still pending, allowing later token requests to reload the script.
