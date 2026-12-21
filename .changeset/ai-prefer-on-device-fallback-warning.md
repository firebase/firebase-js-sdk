---
'@firebase/ai': patch
---

In `InferenceMode.PREFER_ON_DEVICE` mode, log a warning when a request is sent to the cloud because the on-device model doesn't support some of its content (for example, an unsupported `inlineData` MIME type such as `application/pdf`, or a function response), and document this per request fallback. Requests with `functionCall`, `fileData`, `executableCode` or `codeExecutionResult` parts now also fall back to the cloud instead of failing on device.
