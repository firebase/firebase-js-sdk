---
'@firebase/ai': patch
---

Fixed an issue where the final response of a streamed answer dropped a thought signature that the model returned in an empty text part, so a chat did not send it back to the model in later turns.
