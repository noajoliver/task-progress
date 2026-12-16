---
description: With the mod's nudge, a step that has parts gets subtasks nested under it with metadata.parent.
tags: [nudge]
runs: 2
max_turns: 40
allowed_tools: [Read, Glob, Grep, TaskCreate, TaskUpdate, TaskList, TaskGet]
---

The `shop` folder in the working directory holds a small shop's Python modules. Audit three of them, `cart.py`, `checkout.py` and `inventory.py`, and for each one do three checks: (a) find its bugs, (b) list the unit tests it is missing, and (c) note any unclear names. Report each module's three checks in your reply.
