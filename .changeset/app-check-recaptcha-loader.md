---
'@firebase/app-check': patch
---

Fixed reCAPTCHA initialization hanging permanently when the loader script succeeds (`api.js` / `enterprise.js`) but the second-stage client script fails to load or never invokes `ready()`.
