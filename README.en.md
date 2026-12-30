# Memory Atlas

> [!IMPORTANT]
> **This repository has moved into the unified monorepo [`IIIZHTIII/antigravity-orbit`](https://github.com/IIIZHTIII/antigravity-orbit)** (hosting `memory-atlas`, `context-ring`, `usage-pulse`, `codex-bridge`, plus local ONNX & Codex shared-memory companions, with selective single-plugin install). This standalone repo is archived read-only to preserve existing links.

> [简体中文 README](README.md) · Zero-dependency native plugin for **Google Antigravity** (prebuilt bundles + full TypeScript / React source)

A local SQLite persistent long-term memory system for Google Antigravity featuring an interactive **3D Glass Neural Brain, 2D Knowledge Graph, and Cognitive Analytics Dashboard**. Includes hybrid Chinese/English retrieval (FTS5 + local vectors), automatic session hooks, decision evolution chains (`SUPERSEDES`), memory consolidation, and Obsidian Vault export.

## Features

- **Three Interactive Views**: Built-in Three.js **3D Neural Brain**, D3 **2D Force-Directed Knowledge Graph**, and **Analytics Dashboard** with full two-way node/edge editing.
- **Zero-Dependency Local Hybrid Search**: Powered by Node.js built-in `node:sqlite` (FTS5 + local vector scoring) — works out of the box with no external APIs.
- **Optional Reranker Gate**: Runs purely locally by default, with optional UI configuration for any local/cloud rerank endpoint (e.g. local BGE-Reranker or SiliconFlow; optional `MEMORY_ATLAS_RERANKER_LAUNCHER` env var on Windows).
- **Smart Cross-Session Hooks**: `SessionStart` and `PreInvocation` hooks with trivial-query filtering, per-session cooldown, project scoping, `SUPERSEDES` evolution edges, and `memory_consolidate` deduplication.
- **Workspace Sync & Obsidian Export**: Incrementally sync local plugins, rules, and markdown notes into the graph, and export cleanly to an Obsidian Vault or JSONL.

## Requirements

- **Google Antigravity** Desktop (2.0+)
- **Node.js ≥ 22.5** (Node 24 LTS recommended; uses built-in `node:sqlite` with zero native addons)

## Quick Install (Prebuilt, No Compilation Required)

### Option 1: One-Line Installer (Recommended)

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/IIIZHTIII/memory-atlas/main/scripts/install.ps1 | iex
```

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/IIIZHTIII/memory-atlas/main/scripts/install.sh | bash
```

### Option 2: Download Release ZIP

1. Download `memory-atlas-plugin.zip` from [Latest Release](https://github.com/IIIZHTIII/memory-atlas/releases/latest) and extract it.
2. On Windows, double-click **`一键安装_Windows.bat`** (or run `./install.ps1`). On macOS / Linux, run `bash ./install.sh`.
3. Alternatively, copy the extracted `memory-atlas/` folder into `~/.gemini/config/plugins/memory-atlas`.

### Option 3: Direct Git Clone (Prebuilt bundles are included at repo root)

```bash
git clone https://github.com/IIIZHTIII/memory-atlas.git ~/.gemini/config/plugins/memory-atlas
```

Open or restart Antigravity, ensure the plugin is enabled under **Plugins / Customizations**, and launch it from the **side pane `+` button**, the **sidebar**, or by typing `/memory-atlas`.

## Build from Source

```bash
git clone https://github.com/IIIZHTIII/memory-atlas.git
cd memory-atlas
npm install
npm run typecheck
npm run build      # Rebuilds and syncs ui/app.html and server/index.mjs / hooks/memory_hook.mjs
npm run verify     # Runs self-contained MCP smoke tests in a temporary directory
npm run deploy     # Deploys clean runtime files to ~/.gemini/config/plugins/memory-atlas
```

## Privacy & Local Storage

- All data stays locally under `~/.gemini/antigravity/plugin_data/`. Nothing is sent to external servers.
- Your `memory.db` SQLite database and optional gate settings live strictly inside local `~/.gemini/antigravity/plugin_data/`.

## Companion Antigravity Plugins

- **[Context Ring](https://github.com/IIIZHTIII/context-ring)**: Minimalist context-window gauge & 0-token compaction reminder hook
- **[Usage Pulse](https://github.com/IIIZHTIII/usage-pulse)**: GitHub-style monthly token usage heatmap & model breakdown

## Changelog

### v1.3.0 (2026-12-30)
- **Optional Local 512-d Neural Embeddings (Zero-Dependency Fallback)**: Added a dedicated `entity_neural_vectors` table and OpenAI-compatible `/v1/embeddings` integration (works seamlessly with lightweight local ONNX models such as `bge-small-zh-v1.5-int8`, configurable via `MEMORY_ATLAS_EMBED_URL`), incremental embedding on write/sync, and `scripts/backfill_embeddings.mjs`; silently falls back to local 512-d FNV-1a vectors when offline.
- **Working 1-Hop Graph Spreading Passthrough**: Fixed the threshold mismatch where 1-hop neighbors capped at `0.18` were dropped by the `0.24` pre-gate filter in `memory_hook.ts` — strong `viaGraph` neighbors now get up to 2 reserved slots into the reranker gate.
- **Dynamic Project Matching & Cross-Project Query Override**: Matches workspace paths dynamically against known SQLite projects and switches project boost automatically when a user explicitly queries another project or companion plugin.

### v1.2.0 (2026-12-30)
- **Minimalist Editorial Graph & Focus Layering**: Redesigned 3D & 2D views with a calm matte palette, balanced 3D Fibonacci constellation layout, subtle orbital guides, and soft cluster washes. The default **Focus** layer surfaces per-project hubs and top salient memories (preventing dense hairballs), with **double-click project drill-down**, a clean filter popover, and a centered frosted bottom dock.
- **Unbiased 512-d Vectors & FTS5 Fixes**: Fixed sign-bit parity bias in local embeddings (upgraded to 512-d unbiased vectors with automatic re-indexing), corrected FTS5 `bm25()` 4-column weight alignment, and restored true 1-hop spreading activation.
- **Graph Weaving & Evolution Deduplication**: Added one-click graph weaving (anchors orphan nodes and links high-confidence semantic peers), added **Keep Newer · Archive Older (`SUPERSEDES`)** in the consolidation modal, demoted noisy auto-pins, and fixed `brain/` artifact project routing.
- **Skeleton Lazy-Loading & Lighter Hooks**: Streams lightweight graph skeletons over RPC and lazily hydrates full observations in the inspector drawer; narrowed `PostToolUse` matchers and ensured clean XML tag closure under line budgets.

### v1.1.0 (2026-12-29)
- **Auto Handover Sync (`PostToolUse`)**: Added a `PostToolUse` hook that incrementally refreshes, deduplicates, and archives stale nodes whenever `*_精简交接摘要.md` handover docs are written.
- **Turn-End Guard (`Stop`)**: Added a cooldown-protected `Stop` hook to prompt high-signal persistence and `SUPERSEDES` chains at key decisions.
- **3D / 2D Graph Stability**: Hardened `Brain3DView.tsx` and `Graph2DView.tsx` against non-finite coordinates and missing `importance` values, and improved orphan node layout.
- **Rules & Storage Refinements**: Updated `rules/AGENTS.md`, `server/db.ts`, `server/sync.ts`, `server/gate.ts`, and `hooks/memory_hook.ts`.

## License

[MIT](LICENSE) © 2026 IIIZHTIII
