# Radius plugin for ChatGPT

Lets ChatGPT, Codex and Dots read the chats you sync from Radius. Read-only.

- `plugin.json`: the listing, and the test cases OpenAI asks for
- `mcp.json`: the server and its sign-in
- `skills/`: when and how to use the tools

The server is `cloud-agents` in Radius's backend. Its tools are `get_current_work`,
`list_sessions`, `search_sessions` and `read_session`; its events are
`chat.needs_input`, `chat.failed` and `chat.finished`. If those change, update the skills.

## Try it locally

From the repository root, run `codex plugin marketplace add .`, restart the ChatGPT
desktop app, and install **Radius** from Plugins. Restart again after editing.

In Radius, turn on **Settings > Privacy > Sync chats to my Radius account**.
Only chats synced after that are visible.

## Before submitting to OpenAI

Add `review.demo_recording_url` and `publication.release_notes` to `plugin.json`,
then upload a ZIP of this folder at https://platform.openai.com/plugins.
