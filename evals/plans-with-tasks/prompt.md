---
description: With the mod's nudge, Claude plans multi-step work as a task list and keeps it true as it goes.
tags: [nudge]
runs: 2
max_turns: 60
allowed_tools: [Read, Glob, Grep, TaskCreate, TaskUpdate, TaskList, TaskGet]
---

The `shop` folder in the working directory holds four Python modules of a small shop: `cart.py`, `checkout.py`, `inventory.py` and `shipping.py`. Review each module for bugs, one module at a time. Then give me, in your reply, each module's bugs with the line and a one-line fix, and finish with the three bugs you'd fix first.
