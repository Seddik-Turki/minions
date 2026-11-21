# Side-Kicks manual

## Keys

Put free-tier keys in the checkout's `.env` (ignored by git). Recognised names:

| Variable | Provider | Free models |
|---|---|---|
| `NVIDIA_API_KEY` | NVIDIA Build | Nemotron 3 Ultra, Laguna XS 2.1 |
| `GROQ_API_KEY` | Groq | GPT-OSS 120B, Qwen 3.8 vision |
| `CEREBRAS_API_KEY` | Cerebras | GPT-OSS 120B, Qwen 3.8 27B |
| `MISTRAL_API_KEY` | Mistral | Codestral |
| `GEMINI_API_KEY` | Google AI Studio | Gemini Flash / Flash-Lite (trains on inputs) |
| `OPENROUTER_API_KEY` | OpenRouter | `:free` models only |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | Workers AI | GPT-OSS 120B, GLM-4.7 Flash |
| `ZAI_API_KEY` | Z.ai | GLM Flash |
| `COHERE_API_KEY` | Cohere (trial) | Command A Plus |
| `UNOROUTER_API_KEY` | UnoRouter | `:free` models |

OpenCode's built-in free models (DeepSeek V4.1 Flash, Nemotron 3.5) need no key when the OpenCode CLI is installed. On Windows, `node bin/free-sidekick.mjs keys set <provider>` stores a key encrypted for your user instead of `.env`.

## Tools your agent gets

| Tool | What it does |
|---|---|
| `delegate` | Hands a read-only question to a free model. Inputs: `files`, `terminalOutput`, `images`, `publicDocs`. Options: `background`, `prefer` (route ID), `confidential`, `proposeEdit`. |
| `wait_many` | Collects background workers (blocks up to 50 s). `compact: false` returns the full receipt. |
| `follow_up` | Related question on the same inputs. |
| `review_answer` | Records whether a checked answer was right; routing learns from it. |

`SIDEKICK_TOOLS=full` adds `capabilities`, `session_usage`, `cancel`, `list_workspace`, `discover_docs`, `discover_openrouter`, `remember_capability`, `spawn`, `wait`.

The skill (`skills/free-sidekick/`) tells the agent when to delegate (long logs, test output, big files, screenshots), when not to (short text, anything needing shell or edits), to send one combined task per file, and to verify cited lines instead of re-reading. `MODELS.md` lists every model's strengths and limits.

## CLI

| Command | What it does |
|---|---|
| `install [--workspace DIR] [--scope project\|user] [--host claude,codex] [--fallback FreeOnly]` | Registers the server, skill and instruction. Safe to re-run. |
| `doctor` | Checks Node, keys, providers, registrations. |
| `probe <route>` | Live tool-use check of one model. |
| `keys set <provider> [--account ID]` | Saves a key. |
| `reset <route>` | Clears a model's cooldown (e.g. after granting a provider consent). |
| `models --write` | Regenerates `MODELS.md`. |

## Settings

| Variable | Effect |
|---|---|
| `SIDEKICK_CONFIDENTIAL=1` | Only providers that do not train on inputs. |
| `SIDEKICK_TOOLS=full` | All 13 tools. |
| `SIDEKICK_DELEGATE_BUDGET_MS` | Time limit per delegation across failovers (default 240 s). |
| `SIDEKICK_OVH_ANONYMOUS=1` | Keyless OVH routes (very low quota). |
| `SIDEKICK_OPENCODE_CLI=0` | Disable the OpenCode worker. |

## Reliability

Every request gets a JSON-RPC answer; stray output goes to stderr; crashes are caught; an unreadable history file only disables learning. Each delegation fails over across free models, waits once when all are briefly rate-limited, caps provider cooldowns at six hours, and returns within its time budget. OpenCode workers run in a temporary folder holding only the authorized files, with shell, writes and outside reads denied. `resilience.test.mjs` injects each of these faults.

## Adding a provider

Add an entry to `providers.json` (endpoint, key variable, data policy) and routes with a capability card to `routes.json`, then `node bin/free-sidekick.mjs models --write` and `probe <route>`.
