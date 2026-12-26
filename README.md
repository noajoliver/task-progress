<img src="assets/logo.svg" width="64" height="64" alt="Task Progress mark">

# Task progress

A pane of nested progress bars for a Claude Code session: the whole thread at the top, each task of the task list beneath it, subtasks under the task they belong to, and every subagent under the task it was spawned for, with the subagent's own tasks under it.

## What it draws

- **Thread**: one bar for everything the session has planned, with a percentage and `done/total`.
- **Tasks**: a task that has children is a bar; a leaf is a line with `○` (pending), a spinner (in progress) or `✓` (done).
- **Subagents**: `⤷ description`, a bar while running with tasks of its own, a spinner while running without, `✓` once reported, `✗` when it failed or was stopped. Under a running agent, its latest tool call and call count. An agent is not counted as a task; one without tasks weighs as one step, which is finished once the agent ends, however it ended.
- **Band**: while the pane is not on screen, one line above the prompt: `Progress ▰▰▰▱▱ 60% · 3/5 tasks · 1 agent running`.

Buttons at the bottom hide finished rows (`h`) or clear the tree (`c`, pressed twice).

## What it runs, reads and sends

The mod is one hooks module, `hooks/register.tsx`, shipped as readable TypeScript source. It runs inside Claude Code with your permissions, like every mod. It runs no shell commands or programs, installs nothing, and makes no web requests of its own.

**Reads**
- The session's task list and subagents, from the task tools (`TaskCreate`, `TaskUpdate`, `TodoWrite`), subagent starts and reports, and the name of each tool call, for the activity line.
- In a project thread, the text of each checklist update, and of its decision cards and replies, to tell whether the thread is waiting on you.
- In a project thread, the messages that reach the session, and the conversation's transcript (its saved messages): once a session to find its project's name, and while a wait is open to see whether you have answered it.
- The `TASK_PROGRESS_PAGE` and `TASK_PROGRESS_TEAM_PAGE` environment variables.
- Only when a live page is set, or found through the team page: the mod's own `.claude-plugin/plugin.json`, for the version the session loaded (kept once read).
- Only when a live page is set, or found through the team page: files in the session's working folder, to find the repo's logo (an SVG or PNG of 24 KB or less) and brand colour (from stylesheets or a web manifest). It reads no file that is a link or lies outside that folder.

**Changes**
- With `nudge` on, it adds a short note to Claude's context asking it to plan with the task list.
- With `checklist` on, it adds a summary and one line per subagent to a project thread's checklist updates.
- In a project thread with a team page set and no page of your own (see A team page), it adds a note asking Claude to offer, once a thread, to make you one, and to do nothing about it before you say yes.
- It never approves, denies or changes the permission of any tool call, and never changes your settings.

**Sends**
- Nothing, unless you set a live page (the `livePage` option or `TASK_PROGRESS_PAGE`) or a team page (`teamPage` or `TASK_PROGRESS_TEAM_PAGE`). Both are off by default. With only a team page set, a page of your own found through it (below) counts as a live page set.
- With a live page set, each checklist update is written to that page's database through the `claude-artifacts` MCP server (`get_artifact`, `db_get`, `db_write`), with no prompt. A write holds the checklist's header, the mod's version, its project's id and name, its id in the project, its steps with their state, its subagents, and what it is waiting on you for. Each project's document also gets the logo and colour found in its repo and the repo's folder name. The page is an artifact you published yourself, in your own account. No other server or host gets any of this.
- With a team page also set (the `teamPage` option or `TASK_PROGRESS_TEAM_PAGE`), the mod reads each project's switch from your own page (`db_get` on `projects/<project id>`) about once a minute, asks the team page for your id there (`db_whoami`), and writes the same document for each project you switched on to the team page, under that id (`people/<id>/progress/<session id>`), beside a `people/<id>` document holding only when you were last listed. With it go that project's picks from your own page (`projects/<project id>`, copied whole to `people/<id>/projects/<project id>`) and its repo logo and color (`brands/<project id>`: only `logo`, `color` and `updatedAt`, copied to `people/<id>/brands/<project id>`, without the repo's folder name, and not at all where you chose "Use my picks instead"), read with the switch about once a minute and written again then; where your own page has none (or the repo's stays home), the team page is checked once a run (`db_get`) and any copy there deleted. A take-back that fails is tried again at the next read. A project switched off has this run's document taken back (`db_write` delete), and, once a run, its picks and logo and color copies too, from any run: for a project whose picks say it was switched off (`team: false`), the mod checks the team page for them (`db_whoami`, `db_get`) while it stays off. A project never switched on causes no write to the team page. With a team page set and no page of your own (no `livePage`, no `TASK_PROGRESS_PAGE`), the mod reads `people/<id>/own/page` there about once a minute until it finds one (`db_whoami`, `db_get`), for the link of your own page (`page`), which a thread of yours writes there when you say yes to making one, or your choice not to have one (`noPage`). A link is used only once `db_whoami` on that page says you own it, so the team page's owner or Editors can't point your threads at someone else's page (they could still name another page of yours that has a database); your threads then write to it as if it were set. Everyone the team page is shared with can read that link; the page itself stays private to you unless you share it. The team page is a page someone in your organization published and shared with you; everyone it is shared with sees what reaches it.
- Session state (the tree, the page's version) is kept in Claude Code's own mod state, where the session runs. The thread's project, its id in the project, an open wait and whether the page has its document yet are kept with the conversation, in its transcript file, so a resumed session still has them.

## How the tree is built

- Every `TaskCreate` and `TaskUpdate` call in the session, the main conversation's and each subagent's, is observed as it runs. `TodoWrite` lists are mirrored too.
- A task nests under another when it was created with `metadata.parent` (also read: `parentId`, `parentTaskId`) naming that task's id. `metadata.weight` makes a task count for more or less than its siblings; 1 is the default.
- A subagent nests under the task its spawning loop set to in progress most recently (a TodoWrite step counts too). Its tasks nest under the agent.
- If tasks name each other as parent in a loop, the loop is cut at its oldest task, which then shows at the top level.
- Progress is weighted: a leaf counts its weight when completed; a parent is as far along as its children, scaled to its own weight; a completed parent closes everything beneath it. Agents are transparent: as far as their tasks are.

Where the session has a task list, a short system-prompt section asks Claude to keep one for any work beyond a question it can answer without tools: one task per step or item, created as soon as it knows them and before starting on any; parts nested under their step with `metadata.parent`; tasks marked in progress and completed as it goes; and a task marked in progress before spawning subagents for it. Turn it off with the `nudge` option.

## In a project thread

A Claude Code Projects thread, whether it runs in the cloud or on your computer over Remote Control, is followed in the Projects view, where the pane does not show. There the thread's checklist card is the view of progress, and the mod fills it in:

- Each checklist update Claude sends (the thread's `update_progress_checklist` tool, or the older `send_message` with `live_status: "update"`) is mirrored as the tree: a step is a task, and a step indented two spaces under another is its subtask.
- The card gets the list's header, with its summary and a bar, as a row of its own above the steps (`✱ Build the parser · 2/4 · 44% 🟩🟩⬜⬜⬜`, in colored emoji squares, since the card can't color text): `✓` once every step is done and no subagent runs, `✱` once anything started, `○` before. The card sorts its rows by state and, folded, shows only the last few, so once all is done the title row moves to the end, where the folded card still shows it. Under each step, after its own sub-steps, comes a line for every subagent spawned while that step was in progress: `✱ ⤷ description` while it runs, `✓` once it reported, `✓ … (failed)` or `(stopped)` when the agent itself failed or was stopped. A list sent with no header gets the summary on its first step instead.
- The project thread's card shows no header line, trims the indents and has no marks beyond done, in progress and not started. So the header comes back as that title row, every step and agent line sits one level in under that title row: its text starts with an indent of blank braille cells (U+2800, which a trim leaves alone) and, for steps, a `›` per level (`✓ ⠀⠀› Read the spec`, `✓ ⠀⠀⠀⠀›› Numbers`), and an agent that failed or was stopped keeps `✓` with how it ended in its text. An agent that reports normally shows `✓` even when the work it was given failed: the mark is the agent's own status, not a reading of its report.
- The card changes only when Claude updates the checklist, so an agent shows as finished at the next update.
- The system-prompt section asks Claude to keep progress on the checklist rather than in a task list nobody sees there, to mark the step it is on before spawning agents, to indent sub-steps, and to update the checklist when an agent reports. A session counts as a project thread when it has the thread server's `mcp__hearthbot__update_progress_checklist`, even if it also has a task list (cloud threads have both); there, an agent nests under the checklist step in progress rather than a task-list task. Another server's tool ending in `__update_progress_checklist`, or the older `send_message`, counts only when there is no task list, since other sessions can have those too.

- With the `subtaskProgress` option on (the default), an open step that has sub-steps or subagents of its own also gets their count and percentage at the end of its text: `✱ ⠀⠀› Build the button · 1/3 · 33%`. The count is of its parts: sub-steps without sub-steps of their own, and each subagent as one part (done once it ends), whatever tasks of its own it made. The title row counts steps only, so a step's count can include agents the title row's does not. The percentage weighs them as the title row does. The colored bar stays on the title row only, a finished step, struck through on the card, goes without numbers, and a list with no header keeps only the summary on its first step. With the option off, a count Claude writes at the end of a step is its own text and stays.

Turn it off with the `checklist` option.

## Live page in the project chat

A project's chat can't show a thread's checklist card, but it can show a link to a page that keeps itself up to date. `page/index.html` is that page, redrawn as each thread updates its checklist, with no turn of a project's coordinator spent on it. One page can hold every project: each thread's document names its project, and the page has a view for each.

1. Publish `page/index.html` as an artifact of your own, and give it a database (`db` capability, read `view`, write `admin`). Asking Claude in a thread to publish it does both.
2. Set the mod's `livePage` option to that page's link (or its id). Every thread writes there, whatever its project. `TASK_PROGRESS_PAGE` in the threads' environment takes the same value.
3. Pin each project's view in its project's chat: the page's link with `#p-` and the project's id after `chan_` added, such as `<link>#p-01AbC…`. A project's id is the `chan_…` in its threads' messages; ask Claude in a thread of that project for it.

You can also keep a page per project: set `livePage` to one entry per project, `<project id>=<page link>`, split by commas, semicolons or line breaks. A thread in a project no entry names then writes nowhere, and beside project entries a bare link is ignored.

Where the plugin comes from claude.ai (synced to project threads in the cloud and in the Claude desktop app), its options may not be settable. Set `TASK_PROGRESS_PAGE` instead, with the same value: as an environment variable of the project's cloud environment for cloud threads, and as a user environment variable on a computer for its threads there (restart the app after setting it). [docs/setup.md](docs/setup.md) has the steps for each system.

From then on, each checklist update the main conversation sends is also written to the page's document for that session (`progress/<session id>`), through the artifacts server's `db_write`, with no prompt. Only the artifacts server gets the steps, never another server's `db_write`. A link is turned into the page's id once per session with `get_artifact`; the id itself works too. The page is written only after the checklist call succeeds, one write after another; the call waits at most 5 seconds for it, so a slow server never holds the turn for long, and if a page write fails, the next update writes the page again. A failed write is added to that checklist call's result (`task-progress live page: failed: ...`), once for each new reason. A page you shared is written with the `shared_live` mode the artifacts server's refusal names. The server is known by its name (`claude-artifacts`), so a server of your own under that name would get the steps too. A thread learns its project from the first message that names one, and keeps it for the session.

The page's link with no `#` (or with `#all`) opens the dashboard: a tile for every project, newest update first, under figures for all projects together (how many threads wait on you, how many are going, how many agents are running, and how many threads have gone quiet). A tile has a figure for how far its project's threads going are, a line for each of them with a bar of one segment per step (done steps filled, the one in progress half-filled; a plain bar past 24 steps) and what it is doing now (its step in progress and the agent on it), a link to the one that finished last, and a link to all of the project's finished work. Tiles with a thread going come first, then those gone quiet or done. A thread gone quiet is greyed with the time of its last update, and so is a tile whose threads have all gone quiet (in a grey that keeps its text readable, not by fading it). Times read from now ("12 min ago", or the date past a day), with the full time on hover. A project's name opens its view, and a thread's line opens that thread's own view (`#t-…`): its full card, with links to its project and to the dashboard. A project's view (`#p-…`) shows only that project, with an "All projects" link to the dashboard: its threads still going (waiting on you first, gone quiet last), each as a row with its percentage, its bar and what it is doing now, which opens to its nested steps and its agents (a thread waiting on you starts open), then its finished checklists under the day each finished, newest first. The view starts with five rows in all, those still going first; a line below counts what it leaves out ("9 more completed") and **Show more** adds ten at a time. **Hide completed** takes the project's finished work off its view and its tile, and **Show completed**, with the count, brings it back; nothing is deleted. A thread's document holds its latest checklist, so one a thread finished before starting another in the same session is not listed. The choice is stored with the project's picks (`hideDone` in its `projects` document); for a viewer who can't set those, and for `#no-project`, it lasts until the page is reloaded. A choice made on your own page hides nothing on a team page. A finished checklist opens on its own too, with a link to its thread's latest progress where there is newer. `#no-project` shows the threads that name no project: threads outside a project, and threads on builds before 0.3.8. Each project can show its name, icon and color, as in the Projects app: a project's view has a "Name, icon and color" button that opens a picker with a name field, the app's seven colors and its icons. A name set there wins over the one threads report. A thread learns its project's name from its first wake (from 0.3.13; earlier builds missed it there). That wake can reach a session before the mod has loaded, so from 0.3.18 a thread that knows no name for its project by its first checklist update reads its own transcript once a run and takes the name from there; a thread that knew no project at all finds it there too. Only rows that are a wake (or the coordinator's relay that carries the first) or the session context, with its `Project: "…" (id: …)` line, count, so a tag quoted in a reminder, a skill, a tool's output or a relay's cited words and note names nothing. The read happens in the page's write queue, so the checklist call still waits at most 5 seconds; it is made only when a page is set, and a read that fails is tried again at the next update. The engine answers the newest 4096 rows since the last compaction, so a long or compacted thread may no longer hold its first wake. A thread that still finds no name, such as one running from before the update, reports the id alone, and the page then shows "Project" and the start of its id. The choice is stored on the page (in its `projects` collection, one document per project), because nothing a thread or a project's coordinator can read carries the icon or color chosen in the Projects app; set it once per project, and the dashboard, the project's view and its threads' views show that name, the icon beside it, and draw its bars in its color. A project with none set looks as before. Only the page's owner and editors can set them. The icons are [Phosphor Icons](https://phosphoricons.com) (MIT), the nearest match to each of the app's icon names. A project's own logo and brand color win over those picks: once a run, a project thread searches the repos it works in (its folder where that is a git repo or sits inside one, such as a monorepo's app folder, found up to six folders up but never at or above your home folder, so a dotfiles repo there counts for nothing; and each git repo in it; a folder that is no repo is never searched) and sends the strongest repo's find to the page's `brands` collection, one document per project: a logo-named file and a stylesheet's color count for more than an icon, a page's own `<style>` or a manifest, so a backend repo's docs favicon doesn't stand in for the app's brand (ties go to the first by name). The search goes through the whole repo, five folders deep at most, shallow folders first, and leaves out built output, dependencies, tests, fixtures, hidden folders (`node_modules`, `dist`, `build`, `vendor`, `third_party`, `tests`, `fixtures` and the like; `.github` is searched) and any folder that is a repo of its own, such as a submodule, or a list of other companies' logos (`integrations`, `partners`, `providers`, `sponsors`, `customers`, `clients`). A docs site, demo or playground folder (`docs`, `website`, `storybook`, `demo` and the like) is searched as if three folders deeper, since its theme is seldom the app's. The logo is an SVG or PNG of 24 KB or less: a file with `logo` as a word of its name (`logo.svg`, `company-logo.png`, not `logout.svg`) first, then `brand`, `brandmark`, `logomark` or `wordmark`, then an app icon (`favicon`, `icon`, `app-icon`, `apple-touch-icon`, a size after it at most, so not `icon-close.svg`); a weaker kind counts as one folder deeper, the plain name (`logo.svg`) comes before others of its kind and a variant for another ground (`logo-white.svg`, `logo-dark.svg`, `logo-mono.svg`) after them, and SVG comes before PNG. Another company's logo (`google-logo.svg`, `jira-logo.svg` and the like) is passed over; else an icon one of its HTML pages links to (`<link rel="icon">` or `apple-touch-icon`, a local path only, never a URL or one with `..`). The color is `--brand`, `--primary` or `--accent` as the default theme sets it (in `:root`, `html`, `body` or `@theme`, comments left out; a name it sets to something other than hex counts as unset), in a stylesheet (`.css` or `.scss`, whose `//` comments count for nothing) or in an HTML page's own `<style>` (one for every medium only, so a dark or print block is no default), shallow first, a theme-named stylesheet (`globals`, `tokens`, `theme`, `variables`, `colors`) counting as a folder shallower, and one named for another theme (`theme-dark.css`, `print.css`) after all the rest; else a web manifest's `theme_color` (`*.webmanifest` or `manifest.json`), as a hex value. A file that can't be read is passed over. A file that is a link, or lands outside the thread's folder, is not read. A thread looks only when it has a page for its project, and a failed write is sent again at its next update. A project's document keeps the strongest repo's find (a repo is named by its own folder name, and a folder inside a repo from that name down, `acme/apps/web`, so threads in the same repo agree): the document stores how strong its find is, and from 0.3.24 a thread whose find from another repo is stronger replaces it, while one as strong or weaker leaves it as it is, so two repos don't take turns over the tile. A find from the same repo always replaces it. A document from before 0.3.24 stored no strength and counts as the least its fields can score (1 for a logo, 1 for a color), so a stronger find from another repo replaces it but a manifest color alone does not. A document that names no repo was not written by a thread (one set by hand) and no thread replaces it. A document from before 0.3.19 names the repo's app folder (`shop/web`); the same repo's next find replaces it, and so does any find of the thread's own folder, which a later build no longer searches where it is no repo. A color too close to the page's white or black grounds (a toolbar's white or black, a faint tint) is not used, and the search goes on to the next file. A project whose repo has neither keeps its picks; the picker says when a repo's logo or color is in use and has "Use my picks instead" (and back) to turn it off for that project.

### A team page

The same `page/index.html` can serve as a team page on a Claude Team or Enterprise plan: one page that rolls up each member's progress. Each member's threads write only under their own id there, `people/<id>/progress/<session id>`, beside a `people/<id>` document, with their projects' picks and repo brands under `people/<id>/projects` and `people/<id>/brands`. Each member's threads write there for the projects they switched on (below), once the team page is set for them: the `teamPage` option or `TASK_PROGRESS_TEAM_PAGE`, which an Owner can set for everyone in managed settings (`env`).

1. Publish `page/index.html` as an artifact of your own with a database whose rules let each member write only their own part, and the `user` capability with the `profile` scope, so the page can show names:

   ```json
   {"db":{"rules":[{"path":"","read":"view","write":"admin"},{"path":"people","read":"view","write":"admin"},{"path":"people/{self}","read":"view","write":"interact"}]},"user":{"scopes":["profile"]}}
   ```

2. Share it with your organization as **Contributor**. A Contributor can change the page's data, but not the page or its rules, and these rules let them write only under their own id.

On a team page, the dashboard adds a People line (each member, with their threads going and waiting), each project's tile names its member, and a wait reads "Waiting on <name>" when it is someone else's. A member clears their own cards; the page's owner and Editors clear any. Each member's project keeps its own tile and view (its link adds the member's id), even where two members' threads name the same project or thread, and takes only that member's picks and repo brand; the picker shows only for the page's own projects. Names come from the page's `user` capability and are never stored. A team page needs that capability: without it the page can't tell whose a thread is, and every member's wait reads as someone else's.

On your own page, a project's "Name, icon and color" picker has a **Show on the team page** switch, stored with the project's picks (`team`). Nothing reaches a team page unless its project is switched on, so a thread writes there only where its person has their own page too. A thread reads the switch at its first update and again at updates a minute or more later. Switched off, a thread takes back its document at its next update; a document a thread wrote in an earlier run stays until it is cleared. Each team page write runs behind the thread's own page, so the checklist call doesn't wait for it, and one that fails is said on the next checklist result (`task-progress team page: failed: ...`), once for each new reason. A wait reaches the team page wherever the thread's document is still there. A project's picks and its repo logo and color go with its thread's writes, so its tile on the team page looks as it does on its member's own page; a change to them reaches the team page within a minute, at that project's next thread update. The repo a logo came from stays on the member's own page, and a repo logo and color the member turned off ("Use my picks instead") never reach the team page. Switched off, a project's picks and logo and color are taken back from the team page too, whichever run copied them.

A member with no page of their own needs none set: with the team page set and no `livePage` or `TASK_PROGRESS_PAGE`, a project thread offers once to make them one ("Make it", "Not now", "Don't ask again") and does nothing before they answer. On "Make it" Claude publishes `page/index.html` as their artifact and writes its link to `people/<id>/own/page` on the team page (`page`); from then on their threads read it there, about once a minute until found, and write to it once `db_whoami` on it says they own it. "Don't ask again" writes `noPage: true`. A page set in the option or the environment variable wins over one found this way.

### Threads waiting on you

A thread that waits on its person is flagged on the page. It counts as waiting:

- from a decision card (the thread server's `request_decision`) until your next message in the thread, a pick on the card, your words passed on by the coordinator, or the card taken back (`close_decision`);
- from a reply (`post_message`) whose first paragraph asks a question, a sentence ending in `?` (not in code, a link, a heading, a quote, or a bold lead-in with its answer after it), until your next message;
- while the session is held at a permission prompt, a sandbox request or a dialog (the engine's `session.state`), until it moves on. While one is open it is shown in place of the ask beneath it. "Input needed" is left out, since a headless session may report it while it only waits for its next message.

Resolving the thread (`set_thread_resolved`, for its own thread, not one it names by `thread_id`) ends a decision card's or a question's wait too, since a resolved thread needs nothing more from you.

A project thread's process can end while it waits, and the wake with your answer then starts it again before the mod has loaded, so no hook hears that answer. From 0.3.20 the mod keeps each thread's wait, its project, its thread id and whether it has written to the page with the conversation (`lasts: "transcript"`), so a restarted thread still knows them. While an ask stands, it reads the transcript (its newest 4096 rows) at the main conversation's first tool call of each turn, and again at each of the thread's replies (an answer can join a running turn unheard too), but not after the turn's own ask: a wake carrying your word after the thread's latest ask (a decision card or a question that went through, on the thread server or one not connected yet, never a chat connector's) ends the wait, and the page is updated. Only that ask comes down, so a question the turn asks meanwhile stays. A project or thread id read back from the transcript is used only in the shape a wake gives it (`chan_…`, `cmsg_…`). Only a row that starts with a wake counts (system reminders left out), so text that quotes one, such as a compaction's summary, answers nothing. A permission prompt's hold dies with its process, so one kept from an earlier process is dropped at the first call. A kept wait is read back only in the shape the mod writes (its kind, its text cut to 200 characters, an ISO time). Every turn of a project thread ends in a tool call (its reply), so the wait comes down when the thread answers you. Builds before 0.3.20 left such a wait on the page until its card was cleared.

Only the thread server's tools count (`mcp__hearthbot__…`, or a server that also has the checklist tool), so a message sent to another service is no ask. Your next message is a message of yours that the thread's wake is for (not one shown beside it as context), a decision you picked, or, outside a project thread, a prompt typed at the terminal, sent over Remote Control or by an SDK host. A wake that only reports something (a computer linked, another thread's activity), a background task's notification, a schedule or another session leaves a wait as it was. The wait is written to the thread's document (`waiting`: its kind, the question or prompt cut to 200 characters, and when it began) as soon as it starts or ends, once that thread has sent its first checklist update; a wait before then rides on that update. The change is an `update`, which the artifacts server refuses for a document that is gone, so a wait never brings back a card you cleared; the thread's next checklist update writes it again. Each document also names its thread (`thread`, the `cmsg_…` id from its messages), so the page can link to it.

On the dashboard a "Waiting on you" box above the tiles lists every waiting thread, with its project, what it asks, since when, an "Open thread" link to the thread in the Projects app and a link to its progress; the figures above count them, and their lines on the tiles say "Waiting on you". In a project's view and a thread's own view, a waiting thread's card has the ask above its bar, and waiting threads come first, finished or not. The browser tab's title starts with how many threads wait, such as `(2) All projects: live progress`. A waiting thread is never greyed out for going quiet; one that has waited 30 minutes gets a Clear button, in case it ended without a word. The thread's own checklist card is left as it is: the thread already shows its decision card, question or prompt there.

### Threads that were already running

A session loads the mod when its process starts, and keeps that copy until the process ends; nothing reloads it in between (only a plugin loaded straight from a folder, with `--plugin-dir` or a mods folder, reloads while a session runs). In the terminal, `/reload-plugins` loads the installed copy again.

A cloud project thread gets a new process each time it wakes after sitting idle, and each new process loads the newest copy of the plugin from your claude.ai account. So a cloud thread that was running when you updated the mod moves to the new version at its next wake after a pause. Only a thread in the middle of a turn keeps the old version, until that turn ends and it wakes again. Your account's copy follows the repo by itself after a release. A thread that runs on your computer over Remote Control loads the copy the desktop app synced when it started, so there the app needs a full restart (tray too) before threads get a new version. A project's chat (its coordinator) has been seen loading no plugins from your account; where an organization installs the mod through managed settings it may load it, and it then follows the same rule as a cloud thread (not yet checked).

To see which version a cloud session runs, ask it to read its own newest startup event: `get_session` with no id gives its id, `list_events` with kinds `["system"]` lists events, and `get_event` on the newest one with subtype `init` lists `plugins`, each with its `version`.

From 1.3.0 each thread's document names the version of the mod it runs (`modVersion`, read from the mod's own `plugin.json`). A thread still going on a version older than the newest that the same person's documents of the last 24 hours name gets a line under its bar: "Runs 1.2.0, older than 1.3.0: it updates at its next wake after a pause". Finished and quiet threads, and documents from before 1.3.0 or a refresh, are never flagged.

To put such threads on the page, ask the project's chat to refresh it. The project's coordinator sees every thread of its project, so paste this there (or keep it in the project's instructions and just say "refresh the progress page"):

```
Refresh the progress page <page link>: for each thread of this project that list_threads shows working or blocked, read its latest checklist (read_thread: the newest message whose body is {"kind":"status","text":…}) and write progress/fill-<thread id> on that page with db_write (with the document's version when it exists) as:
{ "source": "refresh", "title": the checklist's first line (or the thread's title), "project": { "id": this project's chan_ id, "name": this project's name }, "thread": the thread's cmsg_ id, "updatedAt": now, ISO, "done", "total", "pct": counted over the steps with no sub-steps,
  "steps": [ { "label": the step's text without its marks, "state": ✓ done, ✱ active, ○ todo, "depth": its nesting, from 0 } ] }
and for a blocked thread add "waiting": { "kind": "question", "text": what it last asked, cut to 200 characters, "since": when it asked, ISO }.
```

A refresh is a snapshot: the card says "refreshed" with its time, and greys out like any card once 30 minutes pass without another. A refresh covers one project, since a project's chat sees only its own threads, and it writes only to a page the account can write to (your own, or one shared with you as an editor). Where a thread has more than one document (its own from 0.3.13, which names the thread, and a refresh's), the page shows the newest as that thread's card (a refresh dated ahead of the clock counts as oldest). Clear removes that card and the thread's refreshes; the thread's own document comes back at its next checklist update. A refreshed wait lapses with its refresh: 30 minutes on, the card is greyed like any quiet one, since nothing takes the wait back once you answer. A thread on 0.3.8 to 0.3.12 names no thread in its document, so its own card and a refresh's both show.

A thread that stopped short of done with no update for 30 minutes is greyed out. A screen reader hears each step's state by name ("Done", "In progress", "To do", "Stopped") in place of its mark, and each card's bar as a progress bar. A greyed-out card has a Clear button, which deletes that thread's document (the page's owner and editors can clear). A finished one has none: its project's view hides and shows completed work instead, and its document stays stored. On a team page a finished card keeps its Clear button, so a member can take their work back from the team.

A thread learns its project from the first message that names one, and keeps it for the session; the project's name comes from the first message that carries it, or else from the thread's transcript. A view only chooses what the page shows: anyone who can open the page can open every project's view and the dashboard. The page is private to you unless you share it; before you share it, check that you mean every project on it to be seen.

## Commands

- `/task-progress` (or `/task-progress open`) opens the pane.
- `/task-progress close` closes it.
- `/task-progress clear` forgets the tree.

## Options

Set in the plugin's config menu or under `pluginConfigs.task-progress` in settings:

| option | default | what it does |
| --- | --- | --- |
| `autoOpen` | true | open the pane: in the terminal alone, when a session starts (it waits for a wide enough window); in the apps, the first time a session has something to show (a task, a checklist step or a subagent), so a session that plans nothing, such as a project's chat, opens none |
| `nudge` | true | add the planning section to the system prompt |
| `band` | true | show the summary line above the prompt while the pane is not on screen |
| `activity` | true | show the latest tool call under the thread and each running agent |
| `checklist` | true | in a project thread, add the summary and the subagents to each checklist update |
| `subtaskProgress` | true | in a project thread, give each open step with sub-steps or subagents their count and percentage |
| `teamPage` | (empty) | your team's page (see A team page); each update of a project switched on there is also written to it, under your id. `TASK_PROGRESS_TEAM_PAGE` sets it too |
| `livePage` | (empty) | your live progress page, one link for every project (or `<project id>=<link>` per project); each checklist update is also written there, with the thread's project (see Live page). `TASK_PROGRESS_PAGE` sets it too |

## Install

New to the mod? [docs/setup.md](docs/setup.md) walks through the whole setup: each computer, your claude.ai account for project threads, the live page, and setting `TASK_PROGRESS_PAGE` locally and in cloud environments.

On a Claude Team or Enterprise plan, an Owner can install it for the whole organization through managed settings: see [For a team](docs/setup.md#for-a-team-team-and-enterprise-plans).

At the prompt of a Claude Code terminal session:

```
/plugin install task-progress --marketplace noajoliver/task-progress
```

Or from a shell:

```bash
claude plugin install task-progress --marketplace noajoliver/task-progress
```

Answer `y` to add the marketplace, then pick a scope; the user scope makes it part of every session you start. In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `noajoliver/task-progress`, then Add plugin.

The pane draws on the terminal, the desktop app, VS Code and the mobile apps; the desktop app also shows it as a widget.

## Limits

- The bar can move backwards: new tasks added mid-work grow the total.
- Tasks created before the plugin loaded appear as `Task <id>` once they are updated.
- Where one app runs several conversations (the desktop app's Code tab, Cowork), the engine reports one state for all of them, so a permission prompt in one conversation may be flagged on another's card, or missed while another is busy. Decision cards and questions are always flagged on the right thread.
- Progress follows the task list, so a session where Claude never uses it shows only subagents and tool activity.

## Development

Run `claude plugin test .` and `claude plugin validate . --strict` from the repository.

`evals/` holds four eval cases for `claude plugin eval`, which run Claude with and without the mod and compare. They check that the planning note reaches Claude (`hears-the-nudge`), that multi-step work gets a task list kept current (`plans-with-tasks`), that a step's parts nest under it with `metadata.parent` (`nests-subtasks`), and that a one-line question gets no task list (`quiet-on-small-asks`). Two cases write a small sample codebase into the run's empty workspace with a scaffold script, so pass `--scaffold`:

```bash
claude plugin eval . --scaffold --model claude-opus-5-5
```

Each case runs twice with the mod and twice without; results go to `evals/results/` (not committed). `tsconfig.json` extends `.claude-plugin/types/tsconfig.json`, which Claude Code writes the first time it loads the mod (from your mods folder or with `--plugin-dir`); it is not committed.

## Look

The mark is `assets/logo.svg`: a red square with one full bar and two nested bars partly filled. The brand's tokens (Swiss red `#e4002b` as `--brand`, the grounds, ink, grey, amber for "waiting on you", Archivo, spacing and rules) are in `assets/tokens.css`; `page/index.html` declares the same values inline, so change both together. Since both sit where the mod's brand search looks, this project's tile on the progress page shows them.

## License

MIT. See [LICENSE](LICENSE).
