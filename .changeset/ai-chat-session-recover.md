---
'@firebase/ai': patch
---

Fixed an issue where one failed `sendMessage()` on a `ChatSession` or `TemplateChatSession` made every later `sendMessage()`, `sendMessageStream()` and `getHistory()` call on that session reject with the same error (#10769).
