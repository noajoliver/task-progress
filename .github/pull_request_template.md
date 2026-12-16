<!-- The process is in .claude/CLAUDE.md under "Pull requests". -->

What this does and why, outcome first, in two or three sentences.

## Changes

Grouped by area. Where behavior changes, say what happened before and what happens now.

## Calls to confirm

Decisions made while building that the owner has not made yet, or "None".

## Tests

What proves the change, by test name, and what each test would catch.

## Checks

- `claude plugin test .` (count and result), `claude plugin validate . --strict`, and `npx -p typescript tsc --noEmit -p .`, or why one wasn't run.
- `/code-review` level run and what it found (fixed, or why not).
- Codex review on the latest push: findings fixed, or why not.
- Docs updated in this change (`.claude/CLAUDE.md`, `README.md`), or "None".

## Release notes

Version bump in `.claude-plugin/plugin.json`, and any change to install steps or options, or "None".
