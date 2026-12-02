---
'@firebase/app-check': patch
---

Fixed reCAPTCHA initialization hanging permanently when the loader script succeeds (`api.js` / `enterprise.js`) but the second-stage client script fails to load or never invokes `ready()`. Initialization now fails immediately when the injected client script errors or after a 45-second timeout, allowing later token requests to reload the script.
