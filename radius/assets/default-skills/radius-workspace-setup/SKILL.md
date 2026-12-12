---
name: radius-workspace-setup
description: Set up Radius with selected browser data and existing editor projects, organize projects into Spaces, or connect an agent.
---

# Set up a Radius workspace

For a full setup, start by asking which editor or agent development environment (ADE) and which browser the user uses. Use an interactive question when available and let them skip either source. When the user asks for one step, work on that step and reuse answers they have already given.

## Bring in the browser

Ask which source profile and data they want to bring in. Use Radius's native **Bring In** flow. Start from **Settings → Spaces** for spaces and tabs, or **Settings → Profiles** to bring in a browser profile. The flow discovers supported sources, shows the destination and data choices, and presents any system prompts. Help the user review the choices and get the result from the flow before reporting an import as complete. Keep browser databases, saved credentials, and website sessions inside Radius's native importer.

## Find projects and place them in Spaces

Use the named editor or ADE's recent-project list when it is accessible, or ask for the folders. Resolve selected paths locally and check Git roots when needed to avoid listing several subfolders of one repository. Preserve distinct worktrees when the user uses them separately. The folders and repositories stay in place.

For Cursor and VS Code on macOS, **Open Recent** is the primary list. If using local metadata, read only the `history.recentlyOpenedPathsList` key from the chosen editor's `User/globalStorage/state.vscdb` in read-only mode. The editor roots under `~/Library/Application Support` are `Cursor` and `Code`. Use local folder URLs from that list. For another ADE, use its available recent-project picker or workspace list.

Run `radius space list --json` and inspect existing project groups. Offer a mapping of selected projects to existing Spaces, and suggest new Spaces where useful. Let the user settle any ambiguous mapping. Create new Spaces under **Settings → Spaces** with the Profile the user chose. If you cannot operate native Settings, ask them to do that step and continue after refreshing the Space list. Keep profile boundaries when placing projects.

Reuse an existing project group where possible. For a new project in an open target Space, use `RADIUS_GROUP_ID= radius tab open radius://chat/ --window <target-window-id> --project-path <absolute-folder> --background`. For an existing group in a different Space on the same Profile, use `radius group move <group-id> --window <source-window-id> --space <space-id> --json`. Read the bundled `radius-cli` skill for instance and window targeting. Verify where the projects landed and report the resulting layout and any pending steps.

## Connect an agent

Use the agent picker or **Settings → Agents** to find the agent the user chose and guide them through its provider sign-in when needed. The sign-in surface handles authentication. Once the connection is ready, help the user select the agent for their chat.
