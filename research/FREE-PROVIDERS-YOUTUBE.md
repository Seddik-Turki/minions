# Free LLM APIs on YouTube: what 18 videos say (2026-11-21)

Source: the top 30 results for "FREE LLM API" on YouTube, of which 18 were about free API providers (the rest were local Ollama or unrelated). For each video the description and top comments were read, plus captions for the 11 videos whose captions downloaded before YouTube rate-limited caption requests. Free Sidekick workers (Nemotron, Laguna, Gemini Flash-Lite) did the per-video extraction; raw notes are in `research/yt-results/` and the transcripts in `research/yt-digests/` (not committed).

## The big picture

Almost every video sells the same idea: run a **local gateway** that pools free keys and point **Claude Code at it as its main model**.

| Gateway | How it is set up in the videos | Claimed free volume | Videos |
|---|---|---|---|
| **FreeLLMAPI** (`github.com/tashfeenahmed/freellmapi`, `freellmapi.co`) | Desktop app (Win/Mac), Docker, or mobile; add provider keys in its dashboard; copy one unified key; auto-setup for Claude Code, OpenCode, Hermes. One video uses the Claude desktop app's hidden Developer Mode → Third-Party Inference. | "4 billion" → "7.4 B" → "~10.1 B tokens/month" (87 providers, 1,313 endpoints, per one video) | sHOwbyMbun0, 9nrbsxeUBkY, ANJTdT0Ggrw, cNpt4aAlduU, UdKBjAnfPfE, WC9L6AX-5dg, ULIV03osrw0, pxxFxDEAoUs |
| **OmniRoute** (`npm install -g omniroute`, dashboard on `localhost:20128`) | Add OpenRouter, NVIDIA, Mistral, Groq keys; build a model "Combo" with a routing strategy; point Claude Code's `settings.local.json` at it | "1.62B free tokens per month" | 1GWGCjrgppI |
| **9router** | Round-robin "combo" over 9 free models out of 71 | not stated | (one video) |

**What viewers complain about** (top comments, across videos):
- "You have Claude Code's UI, but the real model is a free model": people are unsure what they are actually running.
- Context gets re-sent every time the gateway swaps models; there is no reasoning control; "horrible models"; answers need iteration.
- Free quotas vanish fast ("OpenRouter's 50 requests blown in two prompts"; "Antigravity quota over in 30 minutes").
- Keys that don't work, Mistral refusing to create a key, a gateway "test connection" stuck red, 404s on GitHub Models.
- Privacy: "none of them say ZDR (zero data retention) and no training"; Google AI Studio trains on free-tier data outside UK/CH/EU.
- "The easier you make it to abuse free tiers, the more likely companies remove them."

**Why this matters for Free Sidekick.** Those complaints are exactly what our design avoids: the paid model stays the brain, and free models only do bulk reading as subagents, with receipts naming the real model, cited evidence, and the parent checking the answer. That is our pitch against the gateway videos. We also already speak FreeLLMAPI: set `FREELLMAPI_URL`, `FREELLMAPI_ADMIN_TOKEN` and `FREELLMAPI_API_KEY`, and its verified single-model profiles become routes.

## Providers mentioned, checked against what we know

| Provider | What the videos say | Our status / verdict |
|---|---|---|
| **NVIDIA Build / NIM** | 40 RPM; Kimi K2.6, MiniMax M2.7, Step 3.5 Flash, Nemotron 3, Gemma | ✅ in use (Nemotron, Laguna), verified live |
| **Groq** | Free key at console.groq.com/keys | ✅ in use, verified live |
| **OpenRouter** | 20 RPM, 50 requests/day; filter models by "prompt pricing = 0" | ✅ in use (Flint verified; Cohere 404) |
| **Google AI Studio** | ~20 RPM; Gemini 3.x Flash; trains on free-tier data | ✅ in use; Flash-Lite works, bigger models overloaded today |
| **Cloudflare Workers AI** | 10,000 neurons/day; Kimi 2.6, GLM 4.7, GPT-OSS | 🟡 route ready, needs your Cloudflare token + account ID |
| **Mistral (La Plateforme / AI Studio)** | Free API key at console.mistral.ai; Codestral, Devstral, Mistral Large | 🆕 worth adding: strong coding models with tools. Free tier may train on inputs; commenters report key-creation failures |
| **Ollama Cloud** | Limits "per 5 hrs/week"; DeepSeek V4 Flash, Nemotron | 🆕 check: would be a free DeepSeek with an API. Our earlier research found no included credits on the $0 plan, so it needs a live test |
| **OpenCode Zen** | "200 requests/5 hrs"; DeepSeek V4 Flash, Nemotron | 🆕 only allowed inside OpenCode, so it needs a CLI-worker backend |
| **Vercel AI Gateway** | "$5 monthly credits" | 🆕 possible: real credits, many models; must never spend beyond the credit |
| **Kilocode / Kilo Gateway** | Free models (Grok Code Fast 1, Nemotron) | 🆕 keyless 200 req/hour per IP; tool support undocumented |
| **Cerebras** | "Generous limits" (May 2026 video) | ❌ now a card-required trial |
| **GitHub Models** | GPT-4o/GPT-5 mini via a GitHub token | [Retired July 30, 2026](https://docs.github.com/en/github-models). Check the offline dossier with `free-sidekick providers inspect github-models --offline`. |
| **Cohere** | Trial key | ❌ 1,000 calls/month, no commercial use |
| **UnoRouter** (not in videos; from your .env) | 142 `:free` models incl. DeepSeek V4 Flash | ✅ GPT-OSS verified; DeepSeek/GLM need your consent |
| Crown LLM, XKiro, Backboard, Godmode | Affiliate links or "free for 1 day" | ❌ skip |

## API keys to get (in order)

1. **NVIDIA Build**: https://build.nvidia.com/settings/api-keys (have)
2. **Groq**: https://console.groq.com/keys (have)
3. **OpenRouter**: https://openrouter.ai/settings/keys (have)
4. **Google AI Studio**: https://aistudio.google.com/apikey (have)
5. **UnoRouter**: have; approve DeepSeek/GLM once at unorouter.com/consents if you accept those upstream providers
6. **Mistral**: https://console.mistral.ai/api-keys (new: Codestral/Devstral)
7. **Cloudflare**: API token + account ID (route already built)
8. **Z.ai**: https://z.ai/manage-apikey/apikey-list (route already built: GLM-4.7 Flash, GLM-4.6V Flash)
9. Optional, to test: **Ollama Cloud** key, **Vercel AI Gateway** key

Put them in `.env` as `MISTRAL_API_KEY`, `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, `ZAI_API_KEY` (Mistral needs a provider entry first).

## Caveats
- Captions came through for 11 of 18 videos; YouTube returned HTTP 429 for the rest, so those 7 rest on descriptions and comments only.
- Numbers are as quoted in the videos, often from months earlier; several providers have changed since (see verdicts).
- Some per-video notes were cut at the worker's output limit; the full transcripts remain in `research/yt-digests/`.
