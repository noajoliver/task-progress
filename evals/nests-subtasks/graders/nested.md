---
type: regex
target: trace
pattern: '(?:\\?"name\\?":\s*\\?"Task(?:Create|Update)\\?",\s*\\?"input\\?":\s*\{[^{}]*\\?"metadata\\?":\s*\{[^{}]*\\?"parent(?:_?(?:task_?)?id|Id|TaskId)?\\?"\s*:\s*(?:\\?"[^"\\]|\d)[\s\S]*?){3}'
---
