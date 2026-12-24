<div align="center">

<img src="https://raw.githubusercontent.com/Moamen-R/claude-bench/master/assets/logo.svg" alt="claude-bench logo" width="520" />

<br />
<br />

**Production-grade open-source bootstrapper & configuration engine for [Claude Code CLI](https://code.claude.com/docs/en/overview) and the Claude Desktop App.**

*Provision 13 specialized engineering & creative workflows, curated skills and MCP servers, and official Anthropic or [OmniRoute](https://github.com/cheaper-inference/OmniRoute) / [9router](https://9router.com/) multi-provider routing in seconds.*

[![npm version](https://img.shields.io/npm/v/claude-bench.svg?style=flat-square&color=D97757)](https://www.npmjs.com/package/claude-bench)
[![Node.js Compatibility](https://img.shields.io/node/v/claude-bench.svg?style=flat-square&color=2E2D2B)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](./CONTRIBUTING.md)

[Quick Start](#-quick-start) • [Key Features](#-key-features) • [Domain Presets](#-13-domain-presets) • [CLI Reference](#-cli-commands-reference) • [Architecture](#-architecture-overview)

</div>

---

##  Quick Start

###  One-Line Run (Zero Install)
```bash
npx claude-bench init
```

Or install globally as a persistent CLI (also exposes the `create-claude-env` alias):
```bash
npm install -g claude-bench
```

### Prerequisites
- **Node.js** `>= 20.0.0`
- **Git** `>= 2.30.0`
- Supported OS: **macOS** (`darwin`), **Linux**, **Windows** (`win32` / **WSL2**)

### Interactive Setup (Recommended)
Launch the guided terminal wizard to detect your OS, choose your routing gateway, and select domain presets:

```bash
npx claude-bench init
```

### Unattended / CI Setup
Provision both Claude Code CLI and Claude Desktop non-interactively using headless flags:

```bash
npx claude-bench init \
  --target both \
  --gateway omniroute \
  --fields fullstack,cybersecurity \
  --scope global \
  --yes
```

---

## 🌟 Key Features

1. **Cross-Platform Claude Installer**: Detects your host environment (`darwin`, `linux`, `win32`, or WSL) and installs the official Claude Code CLI and/or Claude Desktop via native package managers (`brew`, `winget`, `curl`, or PowerShell `irm`). On Linux/WSL, Claude Desktop is skipped with a warning because it is officially supported on macOS and Windows.
2. **Multi-Gateway Routing Engine**: Switch seamlessly between first-party authentication and local multi-provider proxy routing at any time:
   - **Official Anthropic (`official`)**: Removes `ANTHROPIC_BASE_URL` so standard `/login` OAuth or direct `ANTHROPIC_API_KEY` endpoints are active.
   - **OmniRoute AI Gateway (`omniroute`)**: Installs `omniroute`, provisions the `cli-serve` and `cli-models` management skills, and injects `ANTHROPIC_BASE_URL` (`http://127.0.0.1:<port>`, default `4000`) into `~/.claude/settings.json`. Start the local `omniroute` daemon and restart Claude Code to apply routing changes.
   - **9router AI Gateway (`9router`)**: Installs [9router](https://9router.com/) globally via npm (`npm install -g 9router`) and injects `ANTHROPIC_BASE_URL` (`http://127.0.0.1:<port>`, default `4000`) into `~/.claude/settings.json`. Start the local `9router` daemon and restart Claude Code to apply routing changes.
3. **Safety-First Configuration Management**:
   - **Atomic Backups & Instant Rollback**: Takes a timestamped snapshot in `~/.claude-bench/backups/` prior to every write operation (`0o700` dir, `0o600` files) with SHA-256 integrity checks. Revert via `claude-bench rollback` (supports `--list`, `--id`, `--file`, and `--preview`).
   - **Lossless Config Merging**: Preserves existing MCP servers, custom hooks, environment variables, and permission rules inside `~/.claude/settings.json`, `./.mcp.json`, and `claude_desktop_config.json`. Existing customized MCP entries preserve user `args`/`command` and `env` overrides by default (pass `--force` on `init` to replace).
   - **Built-In Security Gate**: Pre-scans skill install commands, MCP configurations, environment variable keys, and repository URLs against shell injection patterns, redirections, unsafe flags, and untrusted hosts before execution.
4. **Composable CLAUDE.md Generation**: Combines multiple domain presets into a unified global or workspace `CLAUDE.md` file wrapped in `<!-- claude-bench:start -->` / `<!-- claude-bench:end -->` markers so custom user instructions are preserved across re-runs.

---

##  13 Domain Presets

Each preset maps curated skills and MCP servers along with domain-specific `CLAUDE.md` instructions (the registry schema also supports `plugin` and `cli-anything` item types; the bundled catalog ships verified skills and MCP servers):

| Preset ID | Domain | Highlights & Focus Areas |
| :--- | :--- | :--- |
| `fullstack` | Full Stack Web | Next.js/React, TypeScript, Prisma/Drizzle, Playwright MCP, database & API workflows |
| `cybersecurity` | Cyber Security | Threat modeling, OWASP verification, static/dynamic auditing, Semgrep MCP |
| `video-editing` | Video Editing | Programmatic video, FFmpeg, Remotion, motion & media workflows |
| `researcher` | Researcher | Literature synthesis, citation workflows, Scrapling & ArXiv MCPs |
| `marketing` | Marketing | Technical copywriting, SEO/CRO auditing, Scrapling & Playwright MCPs |
| `mobile-dev` | Mobile Developer | React Native, Expo, Flutter, mobile UI/UX & offline-first workflows |
| `desktop-dev` | Desktop Developer | Tauri, Electron, native OS IPC bridges, cross-platform packaging |
| `ios-dev` | iOS Developer | Swift 6, SwiftUI, Xcode build/test automation, HIG guidelines |
| `backend-dev` | Backend Developer | Distributed systems, API contracts, PostgreSQL/Redis/Supabase MCPs |
| `frontend-dev` | Front-End Developer | Modern CSS/Tailwind, design systems, WCAG accessibility, Playwright testing |
| `software-eng` | Software Engineer | Clean architecture, TDD/BDD loops, code review (OpenCode Review MCP) |
| `data-engineering` | Data Analyst & Eng | DuckDB, Polars, dbt, Parquet lakehouse, data quality & visualization |
| `ai-ml` | Machine Learning & AI | PyTorch 2.x, Hugging Face, LangGraph, CrewAI, RAG & MLOps evaluation |

---

## 💻 CLI Commands Reference

### Core Commands

| Command | Description |
| :--- | :--- |
| `claude-bench init` | Launch the interactive multi-step setup wizard or run headlessly with flags |
| `claude-bench list [-f <field>]` | Browse and filter curated skills and MCP servers across all 13 fields |
| `claude-bench add <id>` | Install an individual skill or lossless-merge an MCP server by registry ID |
| `claude-bench switch-gateway <mode>` | Toggle routing dynamically between `official`, `omniroute`, and `9router` |
| `claude-bench doctor [--json]` | Run diagnostics on Node, Git, Claude CLI, `uvx`, gateways, registry, and JSON configs |
| `claude-bench rollback [options]` | Restore configs from backup snapshots (`--list`, `--id <snapshot>`, `--file <path>`, `--preview`) |
| `claude-bench export [file]` | Export a portable, secret-sanitized setup profile (`UserProfileSchema`) JSON manifest |
| `claude-bench import <file>` | Validate and apply a shared team setup profile manifest |
| `claude-bench sync` | Validate the bundled registry catalog against schema and security audit rules |

### `init` Flags

| Flag | Values | Description |
| :--- | :--- | :--- |
| `-t, --target <target>` | `cli`, `desktop`, `both` | Target environment(s) to install and configure |
| `-g, --gateway <mode>` | `official`, `omniroute`, `9router` | Authentication and inference routing backend |
| `-p, --port <port>` | `1`–`65535` (default `4000`) | Local daemon port for `omniroute` or `9router` routing |
| `-f, --fields <list>` | Comma-separated IDs | Domain presets to install (e.g., `fullstack,cybersecurity`) |
| `-s, --scope <scope>` | `global`, `project` | Write configuration to `~/.claude` or current workspace `./.claude` / `./.mcp.json` |
| `--profile <file>` | Path to JSON profile | Seed defaults from an exported portable setup profile |
| `--dry-run` | Boolean | Preview planned actions without modifying binaries or config files |
| `-y, --yes` | Boolean | Bypass confirmation prompts for automated/CI execution |
| `--force` | Boolean | Force re-installation of cached skills and overwrite existing MCP entries |
| `-c, --concurrency <number>` | Integer `1`–`10` (default `4`) | Concurrent skill installation workers |

---

## 🔄 Team Profile Sharing

Standardize Claude tooling across your engineering organization with a portable, secret-sanitized profile manifest (no local paths or raw API keys are exported):

```bash
# Export your current configuration
npx claude-bench export ./team-claude-profile.json

# Teammates can preview or apply the shared profile
npx claude-bench import ./team-claude-profile.json --dry-run
npx claude-bench import ./team-claude-profile.json
```

---

## 📐 Architecture Overview

```text
src/
├── cli/
│   ├── index.ts                  # Commander CLI entrypoint & flag parser
│   ├── wizard.ts                 # @clack/prompts interactive TUI flow
│   └── ui.ts                     # Terminal banner, spinners, boxes & table formatters
├── core/
│   ├── os-detector.ts            # OS, shell, WSL, and config path resolution
│   ├── backup-manager.ts         # Atomic multi-file snapshots, integrity checks & rollback
│   ├── security-auditor.ts       # Command injection, env key & URL security gate
│   ├── profile-manager.ts        # Portable profile export/import & secret sanitization
│   ├── diagnostics.ts            # Environment, daemon, registry & JSON config diagnostics
│   ├── fs-utils.ts               # Safe JSON parsing, plain-object guards & atomic writes
│   └── schema.ts                 # Strict Zod validation schemas
├── installers/
│   ├── claude-installer.ts       # Cross-platform Claude CLI & Desktop installer
│   ├── gateway-config.ts         # Shared gateway route validation & injection helper
│   ├── omniroute-installer.ts    # OmniRoute installer & routing injector
│   ├── ninerouter-installer.ts   # 9router installer & routing injector
│   ├── skill-installer.ts        # Audited batch skill installer (npx -y skills add)
│   └── mcp-merger.ts             # Lossless merge into settings, .mcp.json & desktop configs
├── generators/
│   └── claude-md-generator.ts    # Marker-based composable multi-domain CLAUDE.md merger
└── registry/
    ├── registry.seed.json        # Verified offline catalog across 13 fields
    ├── registry-loader.ts        # Safe seed loader with Zod validation
    └── scrapling-sync.ts         # Scrapling MCP merge helper (not yet wired into `sync`)
```

---

##  Development & Contributing

```bash
# Clone the repository
git clone https://github.com/Moamen-R/claude-bench.git
cd claude-bench

# Install dependencies
npm install

# Run in development mode
npm run dev -- init

# Run typechecks and test suite
npm run typecheck && npm test
```

Contributions, new domain presets, and MCP registry additions are welcome! Please run `claude-bench doctor` and ensure all schema checks pass before opening a Pull Request.

---

## 🛡️ License

Distributed under the MIT License. See [LICENSE](./LICENSE) for details.
