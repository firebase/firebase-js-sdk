---
'@firebase/functions': patch
---

Fix callable function results that contain an object with an `@type` key, such as JSON-LD data, failing with "Data cannot be decoded from JSON". Such objects are now returned as plain objects, as in the Android and iOS SDKs.
