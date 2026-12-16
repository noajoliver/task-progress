# task-progress

A Claude Code mod: a pane of nested progress bars for a session's tasks,
subtasks and subagents. The code is in `hooks/register.tsx`, its tests in
`hooks/register.test.tsx`, and the manifests in `.claude-plugin/`.

Project threads load the mod, in the cloud and over Remote Control (a cloud
thread in another project carried its prompt section and ran its tests). There
it fills the checklist card; the pane shows only in Claude Code in the
terminal, the Code tab of Claude Desktop, or Cowork.

## Pull requests

Scope:
- One pull request does one thing its title can name: a feature part, a fix
  or a decision.
- A pull request that changes a decision updates this file in the same
  change. Calls Claude made while building go in the body under "Calls to
  confirm", for the owner to accept or overrule.

Branches and commits:
- Cloud sessions work on their thread's `claude/...` branch, restarted from
  main after a merge and never force-pushed while its pull request is open.
- Commit messages read `Area: what is now true`
  ("Pane: finished rows stay hidden after a clear"). A fix from review names
  whose finding it was ("(Codex)").
- Merge with a merge commit, so each commit's message reaches main.

Opening:
- The tests pass, the manifests validate and the code type-checks. These are
  three separate commands, run from the repo root:
  - `claude plugin test .` runs the mod's tests. It does not type-check: a
    type error still passes.
  - `claude plugin validate . --strict` checks `plugin.json`,
    `marketplace.json` and `hooks/hooks.json`, and must pass: the plugin
    directory applies the same rules. This file lives in `.claude/` so that
    it doesn't trip the plugin-root CLAUDE.md warning.
  - `npx -p typescript tsc --noEmit -p .` type-checks. `tsconfig.json`
    extends `.claude-plugin/types/tsconfig.json`, which Claude Code writes
    (gitignored) the first time it loads the mod, so load the mod once in a
    Claude Code session before running it.

  `plugin test` needs a recent Claude Code (2.1.345 has it; 2.1.86 does not).
  Cloud sessions have been seen running the tests too. Where one can't
  (hooks modules turned off), run them over Remote Control on the owner's
  computer.
- No secrets or real user data in the diff.
- A change to the mod's behavior, options or install steps updates
  `README.md`. A change to what the mod reads, changes or sends updates the
  README's "What it runs, reads and sends" section, which the plugin
  directory's security scan holds the code to. A change users should pick up bumps `version` in
  `.claude-plugin/plugin.json`.
- The body follows `.github/pull_request_template.md`. Numbers are reported as
  measured.
- Before opening, Claude runs its `/code-review` on the diff at the level the
  change calls for, fixes what is real, and reports the level and findings
  under "Checks". The level is the highest one that any part of the change
  matches:
  - `low`: docs, comments, config and manifest values.
  - `medium`: most fixes and small features.
  - `high`: changes to the hooks (`hooks/register.tsx`, `hooks/hooks.json`)
    or anything touching permissions.

  When review fixes rework the design rather than patch it, run it again at
  the same level before asking for the merge go-ahead.
- Open ready for review, not as a draft (drafts get no Codex review). Assign the owner (`noajoliver`).
  Pull requests are opened under the owner's own account, where GitHub
  refuses a review request, so assigning is enough.

Review:
- Codex reviews every push. Every finding gets a reply on its thread, fixed
  (with the commit) or why not, and the thread is then resolved.
- Claude may push fixes for review findings and CI failures to a pull
  request's own branch without asking. A change of scope, or of a decision
  the owner made, is the owner's call.
- Root-cause rule: when a later round finds the same kind of problem as an
  earlier one, fix the rule in one place, with one test that catches every
  site, rather than patch one more site.
- After three Codex rounds with real findings, Claude sums up for the owner
  what keeps coming up, and recommends fixing it at the root, splitting the
  pull request or merging it as it is.

Merging:
- Ready to merge means the tests pass, every review thread is answered and
  resolved, the latest Codex review covers the final commit with no open
  finding (or the owner has said to go past it), and the calls to confirm are
  answered.
- Claude then asks the owner for the go-ahead and merges only once given, for
  that pull request.
