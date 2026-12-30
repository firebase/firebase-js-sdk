---
'@firebase/ai': minor
'firebase': minor
---

Expose `thoughtSignature` publicly on `TextPart`, `InlineDataPart`, `FileDataPart`, `FunctionCallPart`, `ExecutableCodePart`, and `CodeExecutionResultPart` so apps and frameworks managing custom chat history can preserve model thought signatures across turns.
