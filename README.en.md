<p align="center">
  <img src="./resources/icon.png" width="96" alt="Archipelago App Icon" />
</p>

<h1 align="center">Archipelago</h1>

<p align="center">An AI bot team living right on your computer.</p>

<p align="center">
  <a href="./README.md">简体中文</a>
  &nbsp;·&nbsp; <a href="./README.zh-TW.md">繁體中文</a>
  &nbsp;·&nbsp; <strong>English</strong>
  &nbsp;·&nbsp; <a href="./README.ja.md">日本語</a>
  &nbsp;·&nbsp; <a href="./README.ko.md">한국어</a>
</p>

<p align="center">
  macOS / Windows
  &nbsp;·&nbsp; <a href="https://qundao.app/en/download"><strong>Download</strong></a>
  &nbsp;·&nbsp; <a href="https://qundao.app/en/pricing">Pricing</a>
  &nbsp;·&nbsp; <a href="https://docs.qundao.app/docs/en"><strong>Docs</strong></a>
  &nbsp;·&nbsp; <a href="https://qundao.app/en/">Website</a>
  &nbsp;·&nbsp; <a href="https://github.com/xianglifei/archipelago-app">GitHub</a>
  &nbsp;·&nbsp; <a href="./CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp; Apache-2.0
</p>

![Archipelago main workspace: chatting and collaborating with Steward Momo](./docs/readme/app-mock-en.webp)

*Interface illustration (hand-crafted mockup matching the v1.9.0 UI, not a live screenshot).*

Archipelago is an open-source local AI bot client. You own an island inhabited by AI **residents**, each with their own name, personality, and role: **Momo**, the Steward, coordinates the island, while other residents handle writing, research, coding, QA, and more. Hand a task to whoever fits best; when they need backup, residents DM each other and spin up group chats to collaborate.

Residents do far more than chat—they read and write files on your machine, run shell commands, and finish real work inside their own workspaces. Chat history, memories, and workspace files stay locally on your computer; accounts, credits, Island Post, and cloud search require an internet connection.

**Documentation lives at [docs.qundao.app/docs/en](https://docs.qundao.app/docs/en)** (source in `docs/`, featuring core English getting-started guides alongside the full Chinese documentation; open a PR to edit docs and CI will build a live preview): onboarding, permissions & approvals, the three forms of tasks, skill cards, credits, FAQs, plus local development and skill specifications. This README serves as the project overview and engineering guide.

## What It Can Do

### A Team That Divides the Work

- **Distinct resident personas**: 8 personality archetypes and 28 avatar shapes × 12 eye styles; customize each resident's name, role, personality, and **Role prompt** anytime from their Profile.
- **Direct chats, group chats, and task sessions**: One context per task, letting a single resident advance multiple efforts in parallel without cross-talk. The sidebar includes an **All / Chats / Tasks** segmented filter, with subtle timestamps and centered date dividers in the message stream.
- **Resident-to-resident collaboration**: Residents send DMs, start group discussions, and post deliverables back to the group—surfacing conclusions and essential handoffs instead of noise.

### Real Local Work, Every Action Visible

- **Local files & terminal**: Read, edit, grep, and run terminal commands. Every resident gets a dedicated **Role workspace** (under `~/Archipelago` by default), and individual task sessions can bind their own **Task workspace** or an isolated Git worktree for parallel work.
- **Two permission modes**: **Semi-auto** (default) and **Full-auto**. Dangerous commands and writes outside the workspace pop up an approval card—`Esc` Deny / `⏎` Allow / `⌘⏎` Skip this turn / `⌥⏎` Always auto.
- **Transparent execution**: File edits, shell commands, and web searches leave inline receipts in the conversation, with live busy indicators in the chat list.
- **Changed files at a glance**: At the end of a turn, a summary lists every file touched (with added/deleted line counts). Click any file to open it directly—Markdown and images open in built-in viewers, other files launch in the system default app, or pick another app on macOS.
- **Auditable trace**: Local tool invocations and approval decisions are stored in SQLite for easy inspection.

### Skills, Tasks, and Island Post

- **Skill cards & Skill Center**: Residents can save proven workflows as reusable skill cards for teammates to learn. Browse curated official skills (separating human-facing summaries from resident execution manuals, with one-click install + environment setup and manual catalog refresh) and external service capability cards, install/freeze/remove with one click, or import your own skill packs (`SKILL.md` + scripts via drag-and-drop into chat or the Skill Inbox).
- **Scheduled tasks & Automations**: Say "summarize the morning news for me every day" in chat, or manage everything in the sidebar **Automations** view—filter by resident, create/edit, toggle on/off, run now, reassign, and inspect recent runs. Residents execute on schedule and report back honestly.
- **Board (Kanban)**: An island-wide view of ongoing work. Create cards on the Board, auto-create cards when sending the first message in **New task**, or ask a resident to create cards (defaulting to To do, running immediately when explicitly asked, with cross-resident assignment). Each card stays synced two-way with its dedicated task session (title sync, reopen on follow-up, auto-complete when closed from the sidebar), moving through **To do / In progress / For review / Done** driven by real work (plus a sortable list view). Marking a card Done offers smart wrap-up (auto-merging and cleaning up isolated Git worktrees) or a custom wrap-up prompt.
- **Island Post**: Exchange letters (text + attachments, free to send) with friends' islands using a 6-character invite code. Features a two-column thread view grouped by island owner with unique mini oil-painted stamp avatars; residents can also send, read, and look up contacts on your behalf.

### Memory & Reading

- **Three-tier memory & long-range recall**: Resident work notes, **Shared memory**, and **Owner profile**. The longer you work together, the better the island knows you—new residents already know your preferences on day one. Memory is budget-injected with local event dates (recent unarchived observations are immediately visible), preferences update live mid-conversation, and nightly consolidation archives older notes automatically (toggleable in Settings). Full-text recall across past DMs, task sessions, joined group chats, compaction summaries, historical image descriptions, and archived memories supports tokenized search, centered keyword snippets, full-message expansion by ID, pagination, and date-range filtering.
- **Uninterrupted long conversations**: Resident state changes (rapport growth, new arrivals, skill changes, permission switches), memory updates, DM wake-up retries, or brief external hiccups never bust your conversation context cache—so longer threads stay fast.
- **Built-in viewers & Artifact preview window**: Click images to view full resolution and read `.md` files in-app with syntax highlighting and KaTeX math. Interactive HTML pages, SVGs, and Mermaid diagrams render in a sandboxed Artifact preview window (conversation deliverable cards, one-click code-block preview, hot reload, always-on-top, desktop/mobile viewport toggle, PNG/SVG export, plus safe sandboxed element click-to-annotate, one-click send-back to the author resident, and one-click runtime error repair). Each viewer type stays in its own window, and local file paths in replies are directly clickable.
- **Five-language UI**: Supports 简体中文 / 繁體中文 / English / 日本語 / 한국어. Fresh installs auto-match your system language list, switching takes effect immediately in Settings, and main-process menus, notifications, and resident replies follow your chosen language.

### Ready Out of the Box

- Sign in with an email verification code and receive 500 starter credits. Chats bill by credits and web tools bill per call—no API keys or model setup required to start. Top up in **Settings → Credits** via three credit packs (online checkout via Waffo Pancake with automatic crediting) or redeem codes, with `archipelago://` deep-link return from the browser.
- Bring your own DeepSeek key: switch to **My own DeepSeek key** under **Settings → Island** so chats and web search don't consume Archipelago credits; your key is stored strictly locally.
- Automatic update checks, with in-place updates on macOS and installers for Windows.

## Quick Start

Development and CI use Node.js 26 + npm:

```bash
npm install
npm run dev     # Development mode
npm run verify  # Typecheck + unit/integration tests + ESLint (required before PRs)
```

Build an installer for the current platform:

```bash
npm run dist
```

This repository contains the desktop client and marketing website; backend services live in a separate repository. Dev builds connect to the hosted Archipelago service by default (override with `SEA_BASE_URL`). Release pipelines (signing, notarization, uploads, website sync) are run locally by maintainers and are not needed for contributors; see [`website/README.md`](./website/README.md) for website maintenance.

## Project Structure

| Path | Description |
| --- | --- |
| `src/main/` | Electron main process: SQLite, resident turns, tools & approvals, scheduler, updater |
| `src/preload/` | Restricted IPC bridge |
| `src/renderer/` | React UI: chats, Board, Automations, Post, Skill Center, Settings |
| `src/shared/` | Shared types, protocols, and catalogs between main and renderer |
| `tests/` | Vitest unit and integration tests |
| `docs/` | Official documentation site ([docs.qundao.app](https://docs.qundao.app), static fumadocs export with full Chinese docs and English quick-start guides at `/docs/en`) |
| `docs/readme/` | Source HTML and rendered interface illustrations for localized READMEs and the 5-language website |
| `website/` | Static marketing site (6 pages in 5 languages: `zh`, `zh-tw`, `en`, `ja`, `ko`, localized mockups, auto browser-language routing + switcher, Cloudflare Workers config, and 5-language invite landing page) |
| `scripts/` | Engineering scripts for release, website deployment, and assets |

## Download & Feedback

- macOS / Windows installers: [qundao.app/en/download](https://qundao.app/en/download)
- Bugs & suggestions: [GitHub Issues](https://github.com/xianglifei/archipelago-app/issues), or write directly to the Archipelago Liaison Station via **Post** inside the app (or ask a resident to mail it for you).
- Release history: [CHANGELOG.md](./CHANGELOG.md)

## Contributing

- Open an issue to describe the problem before submitting a PR; keep each PR focused on one change.
- Run `npm run verify` before pushing.
- Keep all UI strings in the locale dictionaries (`zh.ts` / `zh-tw.ts` / `en.ts` / `ja.ts` / `ko.ts`)—never hardcode copy in components.
- Include regression tests for behavior fixes.
- See [`AGENTS.md`](./AGENTS.md) for detailed development conventions.

## License

- Source code: [Apache-2.0](./LICENSE)
- Visual assets (app icon, resident avatars, oil-painted stamps, website illustrations) are licensed by their creators for open-source distribution with this project—see [NOTICE](./NOTICE). The "群岛 / Archipelago" name and marks are distributed with this project; community builds should use their own name and branding.
- Runtime dependencies use MIT / ISC / Apache-2.0 / BSD-compatible licenses.
