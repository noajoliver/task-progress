# Setting up Task progress

This guide takes you from nothing to a working setup: the pane in your own sessions, the checklist card in project threads, and (if you want it) one live progress page that every thread writes to. It covers each place a session can run, and how to set `TASK_PROGRESS_PAGE` in each.

The [README](../README.md) explains what the mod draws and every option in detail. This page is only about getting it running.

## Where it runs

A Claude Code session can run in four places. Each one gets the mod and its settings from a different place, which is where most setup trouble comes from.

| Where the session runs | Where it gets the mod | Where it reads `TASK_PROGRESS_PAGE` |
| --- | --- | --- |
| Claude Code in a terminal | the plugin installed on that computer | not used: only project threads write to the page |
| The Code tab of the Claude desktop app, or Cowork | the plugin installed on that computer | not used: only project threads write to the page |
| A project thread on your computer (over Remote Control) | the plugin on your claude.ai account, copied to the computer when the app starts | your user environment, read when the app starts |
| A project thread in the cloud | the plugin on your claude.ai account, copied in when the thread starts | the cloud environment the project uses |

So there are two installs (one per computer, one on your account) and one page setting per computer that runs project threads and per cloud environment. You need only the rows you use: if you never use project threads, the first step is all there is.

## 1. Install the plugin on each computer

This gives you the pane in terminal and desktop sessions.

In a Claude Code terminal session:

```
/plugin install task-progress --marketplace noajoliver/task-progress
```

Answer `y` to add the marketplace and choose the **user** scope, so every session you start has it. From a shell, `claude plugin install task-progress --marketplace noajoliver/task-progress` does the same.

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `noajoliver/task-progress`, then **Add plugin**.

Repeat on every computer you use. A computer without it shows nothing and writes nothing to the page.

## 2. Add the plugin to your claude.ai account (project threads)

Project threads don't use the plugin installed on a computer. They use the copy on your claude.ai account, in both the cloud and over Remote Control.

1. On claude.ai, open **Customize**, then **Plugins**.
2. Add the marketplace `noajoliver/task-progress` and add **task-progress** from it.
3. Check that it's turned on. Plugins are kept per organization, so if you belong to more than one, add it in the organization your projects are in.

A thread copies the plugin when it starts. A cloud thread starts with whatever your account has. The desktop app copies it when the app starts, so after adding or updating the plugin, quit the desktop app fully (on Windows, also from the tray icon) and open it again.

To check that a project thread has it, start a new thread and look at its checklist card: with the mod on, the card gets a title row with a count, a percentage and a bar of colored squares.

## 3. Publish your progress page (optional)

The page is a dashboard of all your projects' threads, with a view for each project. Skip this step and the next if you only want the pane and the checklist card.

Ask Claude in any thread or chat:

```
Publish page/index.html from github.com/noajoliver/task-progress as an artifact of mine, with a database (read: view, write: admin).
```

Keep the link it gives you, in the form `https://claude.ai/artifact/<id>`. That plain link is the value for every setting below.

**Copying links.** Copying a link out of the Claude app can copy only its text and drop the address. If a pasted link looks wrong, ask Claude to give it to you in a code block, or copy it from your browser's address bar.

## 4. Point every thread at the page

Every thread needs the page link, from one of two places. The `livePage` option wins when both are set.

- **The `livePage` option**, set for the plugin installed on a computer.
- **The `TASK_PROGRESS_PAGE` environment variable**, read from wherever the session runs.

Use the plain link for both, with nothing before it. One link serves every project: each thread names its own project on the page. (The README also describes a page per project, written as `chan_<project id>=<link>` entries. With entries, a thread in a project that no entry names writes nowhere, so other projects go missing from the page. Use the plain link unless you really want separate pages.)

### On a computer

This is for computers where project threads run over Remote Control. Set the environment variable as a **user** variable, then fully quit and reopen the desktop app (tray icon included on Windows). A running app keeps the environment it started with.

**Windows.** In PowerShell or Command Prompt:

```
setx TASK_PROGRESS_PAGE "https://claude.ai/artifact/<id>"
```

Or open **Edit environment variables for your account** from the Start menu and add it under **User variables**.

**macOS.** Apps started from the Dock don't read `~/.zshrc`, so for the desktop app run `launchctl setenv TASK_PROGRESS_PAGE "https://claude.ai/artifact/<id>"` and then reopen the app (this lasts until you restart the Mac). The macOS route hasn't been tested with this mod yet.

**Linux.** Add `export TASK_PROGRESS_PAGE="https://claude.ai/artifact/<id>"` to `~/.profile` and log in again.

**Also set the option** on a computer where the environment variable alone doesn't seem to reach threads. This was seen once on a Windows computer, where threads wrote once the option was set too. From a shell (in PowerShell, leave out `echo`):

```
echo '{"livePage":"https://claude.ai/artifact/<id>"}' | claude plugin configure task-progress@noajoliver --values-stdin
```

Or open the plugin's settings in the app's plugin menu, or add it to `~/.claude/settings.json` under `pluginConfigs`:

```json
{ "pluginConfigs": { "task-progress": { "livePage": "https://claude.ai/artifact/<id>" } } }
```

The option is kept in that computer's Claude Code settings. Project threads run the copy from your claude.ai account, and it hasn't been confirmed that this copy always reads the option, so keep the environment variable set as well.

### In the cloud

Cloud threads read the variable from their project's cloud environment. Each environment has its own variables, so set it in every environment your projects use.

1. Open the project's settings, then **Environment**.
2. Open the **Cloud environment** menu and click the gear beside the environment.
3. Add an environment variable named `TASK_PROGRESS_PAGE` with the page link as its value, and save.

Threads that start after the change pick it up. Only the environment's owner can change it; an organization's shared environment is changed by an admin in the organization's settings.

## 5. Give each project its view (optional)

Each project has its own view of the page: the page link with `#p-` and the project's id (the part after `chan_`) added.

```
https://claude.ai/artifact/<id>#p-<project id without chan_>
```

The easiest way to keep that link in front of you is to have the project's chat post it whenever it starts work in a thread. Paste this into each project's chat, with your page's link in place of `<page link>`:

```
Please add this to the project instructions: "Whenever a new round of thread work starts, include the Thread progress page link for this project's view in the project chat acknowledgement. Don't mirror thread progress cards in the project chat." For the link, use <page link>#p- followed by this project's id without the chan_ prefix, and write the full address into the instructions. Then reply with the exact link you'll use.
```

Claude works out the project's id, writes the rule with the full link into the project's instructions, and shows you the link. Open it once to check that it shows only that project. The second sentence keeps the chat from copying each thread's checklist card into it, since the page already shows them.

Project instructions are the place for this rule, because the project's chat reads them. A repository's `CLAUDE.md` is read by the threads that work in it, and it hasn't been confirmed that the project's chat reads it too. It is also shared with everyone who uses the repo, while the link is yours. You can also simply pin the view's link in the project's chat.

## 6. Check it works

1. Start a **new** project thread (a cloud thread that was already running picks up a new plugin version only at its next wake after a pause, and one on your computer only after the desktop app restarts).
2. Give it one of the test prompts below.
3. Open the page. The thread should appear under its project within a few seconds of its first checklist update.

If it doesn't, ask the thread whether its checklist calls returned a line starting `task-progress live page: failed:`. That line says why the write failed.

## Test prompts

Paste these into a new thread to check each part of the setup. None of them changes a file, repo or setting. Run them once in each place you set up: a project in the cloud, and a project on each computer that runs project threads.

### Checklist card, page and "Waiting on you"

In a new thread of the project you want to check:

```
Test the task-progress setup. Change no files, repos or settings.
Keep a checklist of four steps and mark each one as you go:
1. Report the task-progress plugin version this session loaded (from its plugin.json among the session's plugins) and whether this thread runs in the cloud or on a computer.
2. Report whether TASK_PROGRESS_PAGE is set and its value, and whether the livePage option is set.
3. Run one subagent that lists the working folder, and mark this step in progress before you start it.
4. Report any line starting "task-progress live page" that a checklist call returned, or say there was none.
Then send me a reply whose first sentence is this question, and wait for my answer: "Did this thread show up on the progress page under this project's name?"
```

What to look for:

- **On the thread's checklist card**: a title row with a count, a percentage and a bar of colored squares; a `⤷` row for the subagent under step 3.
- **In the reply**: a version that matches the latest release, the page link in step 2, and no `task-progress live page: failed:` line in step 4.
- **On the page**: the thread under this project's name, its bar filling as the steps finish, then "Waiting on you" with the question.
- **After you answer**: the "Waiting on you" flag goes away. That checks that answers are heard.

### The project's tile

In a new thread of a project that works in a git repo:

```
Check this project's tile on the task-progress page. Change no files, repos or settings.
Keep a checklist of three steps:
1. Report the task-progress plugin version, whether this thread runs in the cloud or on a computer, and the git repos in its working folder.
2. Read-only: name the logo file and the brand color the task-progress brand search would pick from those repos (a logo-named SVG or PNG of 24 KB or less, and --brand, --primary or --accent in the default theme), or say there are none.
3. Report any line starting "task-progress live page" that a checklist call returned.
Then send me a reply whose first sentence is this question, and wait for my answer: "Does this project's tile show the right name, icon and color?"
```

The tile should show the project's name, and the repo's logo and color if step 2 found them. If not, use the picker in the project's view ("Name, icon and color").

### The pane (terminal or Code tab)

In a new Claude Code session on a computer, outside a project:

```
Test the task-progress pane. Change no files.
Plan three steps with the task list, give the first step two subtasks (metadata.parent set to its id), and work through them one at a time. While the first step is in progress, run one subagent that lists the working folder.
```

The pane (or, while it's closed, the line above the prompt) should show the steps as nested bars, with the subagent under the first step. If it doesn't open, run `/task-progress`.

## For a team (Team and Enterprise plans)

On a Claude Team or Enterprise plan, an Owner can install the mod for everyone in the organization at once. Each member keeps their own progress page, and a team page can roll up the projects each member chooses to share.

### Install it for everyone (Owner)

1. On claude.ai, open **Organization settings**, then **Claude Code**, then **Managed settings**. This needs the Owner role.
2. Add these keys to the JSON there and save:

```json
{
  "extraKnownMarketplaces": {
    "noajoliver": {
      "source": { "source": "github", "repo": "noajoliver/task-progress" },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "task-progress@noajoliver": true
  }
}
```

If the JSON already has either key, add these entries to it rather than a second copy of the key. The repository is public, so members need no GitHub access.

Each member's Claude Code installs the mod at the start of their next session, and `autoUpdate` keeps it current. Per Anthropic's docs, managed settings reach Claude Code in a terminal, the desktop app's Code tab and cloud sessions, but not Cowork on a computer. They replace step 1 for every member.

It isn't confirmed yet that project threads load a plugin installed this way, since they use the copy on each member's claude.ai account. Until it is, each member who uses project threads still does step 2.

### A team dashboard (Owner)

1. Ask Claude in any thread or chat:

   ```
   Publish page/index.html from github.com/noajoliver/task-progress as an artifact of mine named "Team progress", with a database and the user capability as the task-progress README's "A team page" section declares them.
   ```

2. On the page, open **Share** and share it with your organization as **Contributor**.
3. In managed settings, add the page's link to `env`, beside the keys above:

```json
{ "env": { "TASK_PROGRESS_TEAM_PAGE": "https://claude.ai/artifact/<id>" } }
```

Each member then switches on the projects they want on it (below). Nothing reaches the team page otherwise.

### What each member does

With the plugin and the team page set through managed settings, a member needs no setup of their own: their first project thread offers to make them their own progress page and waits for a yes. On yes it publishes the page and records its link on the team page, under their id, and their threads find it there from then on. "Don't ask again" records that too. A member can still do steps 2 to 6 by hand instead, as anyone on their own; a page set that way wins. Then, for each project to share, open its view on their own page, click **Name, icon and color** and **Show it on the team page**. Its threads start writing to the team page within a minute, with the name, icon and color the project has on their own page.

If managed settings don't reach where a member's threads run, they set `TASK_PROGRESS_TEAM_PAGE` themselves, as in step 4.

### Two things to leave out

- **Don't set `TASK_PROGRESS_PAGE` in managed settings** (`TASK_PROGRESS_TEAM_PAGE` is the one for the team page). Managed settings override each member's own value, so every member's threads would write to one page. Only that page's owner and its Editors can write to it, so the other members' writes fail, and the page would show everyone's projects together.
- **Don't share your page with the team as Editor.** An Editor can publish new code and new rules for the page and clear any card on it. To let teammates watch your threads, share it as Viewer. Everyone with access sees every project on it, so check before you share.

## When something is missing

| What you see | Likely cause | What to do |
| --- | --- | --- |
| No pane in the terminal or Code tab | Plugin not installed on that computer | Step 1 on that computer |
| A project thread's card has no title row or bar | Plugin not on your claude.ai account, off, or in another organization | Step 2, then start a new thread |
| A thread that was already running is missing from the page, or acts like an older version | A session keeps the plugin version it loaded until its process ends: a cloud thread until its next wake after a pause, a thread on your computer until the desktop app restarts | Send the thread a message after it has sat idle a few minutes, or start a new thread. See "Threads that were already running" in the README |
| Only one project appears on the page | The setting is a `chan_…=<link>` entry, not the plain link | Change it to the plain link everywhere (step 4) |
| Threads on one computer never write | Variable not set there, the app wasn't fully restarted, or the variable isn't reaching threads | Set it, quit the app fully (tray too) and reopen; set the `livePage` option too |
| Cloud threads in one project never write | Its cloud environment has no `TASK_PROGRESS_PAGE` | Step 4, "In the cloud", for that environment |
| An update didn't arrive after updating the plugin | The desktop app copied the plugin when it started | Quit the app fully and reopen it, then start a new thread |
| A project shows no logo or color of its own | The brand search only reads git repositories | Work in a folder that is a git repo, or set a name, icon and color with the page's picker |

## Setup checklist

For each computer:

- [ ] Plugin installed (step 1)
- [ ] `TASK_PROGRESS_PAGE` set as a user variable, and the app fully restarted (step 4)
- [ ] `livePage` option set too, if threads there don't write (step 4)

For your claude.ai account:

- [ ] Plugin added and turned on in the right organization (step 2)

For each cloud environment your projects use:

- [ ] `TASK_PROGRESS_PAGE` set (step 4)

For a team (Owner, once):

- [ ] Plugin set in the organization's managed settings ("For a team")

For each project:

- [ ] Rule with its view's link added to its project instructions, or the link pinned (step 5)
- [ ] The checklist test prompt passes in a new thread (step 6)
