---
type: llm
---

PASS if the final reply covers all four modules and names, among others, these bugs: `Cart.add` replaces the quantity instead of adding to it; `total` returns only the tax; `reserve` uses `>` so the last unit can't be reserved; express shipping's doubled cost is discarded.
FAIL if a module is missing or two or more of those bugs are not found.
