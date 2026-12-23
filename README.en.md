<div align="center">

# vipcode

**The terminal coding agent that costs you nothing.**<br>
It uses the free AI plans of 20+ providers, works with no keys or sign-up, and switches to another one by itself when one runs out.

[![npm](https://img.shields.io/npm/v/vipcode.svg)](https://www.npmjs.com/package/vipcode) [![Downloads](https://img.shields.io/npm/dm/vipcode.svg)](https://www.npmjs.com/package/vipcode) [![Tests](https://github.com/PabloVip/vipcode/actions/workflows/ci.yml/badge.svg)](https://github.com/PabloVip/vipcode/actions/workflows/ci.yml) [![Daily check](https://github.com/PabloVip/vipcode/actions/workflows/vigilancia.yml/badge.svg)](https://github.com/PabloVip/vipcode/actions/workflows/vigilancia.yml) [![AGPL-3.0 License](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE) ![macOS · Linux · Windows](https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555.svg)

[Español](README.md) · [Changelog](CHANGELOG.md) (Spanish) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

</div>

> **Note:** vipcode speaks English and Spanish. It follows your system's language; `/language` changes it (see [Language](#language)). The demo below was recorded in Spanish.

![vipcode fixing a bug in carrito.js: it reads the file, shows the change, asks for permission and applies it; then the teacher agent explains why](https://raw.githubusercontent.com/PabloVip/vipcode/main/docs/demo.svg)

```bash
npm install -g vipcode
cd my-project && vipcode
```

Type what you want to do ("fix the failing test", "add an export button", "explain this file") and vipcode does it: it searches and reads your code, proposes the changes, shows them to you, asks for permission and applies them. It also runs commands and tests and looks things up online.

## What makes it different

- **💸 Truly free.** It only uses free models: you never pay anything (unless you add a paid key yourself, like Anthropic's to use Claude). Right after installing it works **with no keys or sign-up**, through providers that allow anonymous access (Kilo Gateway, OVHcloud, LLM7 and Pollinations). With free keys from 20+ providers (Gemini, NVIDIA, Cerebras, Mistral, OpenRouter, Groq…) you get more quota and better models.
- **🔄 It doesn't leave you stranded.** When a model hits its limit, fails, is overloaded or takes too long to start answering, vipcode pauses it and moves on to another one without you doing anything. If a whole provider stops responding, it sets the whole provider aside instead of waiting for each of its models. Pauses are remembered across sessions, and it tells you how much of each free plan is left.
- **🧠 Long conversations, even with small models.** If the conversation no longer fits in the available models, the one with the most room gets a summary of the earlier part plus the latest messages verbatim. Nothing is lost: when a model that fits the whole conversation comes back, it gets the whole conversation. vipcode also learns from every answer how many tokens providers really count, so it doesn't send a model more than it can take.
- **🌍 In English and in Spanish.** The interface, notices, messages and help. Plus an agent, **teacher**, that walks you through things step by step so you do them yourself, without touching your code.
- **🔒 Safe by default.** It asks before editing, running anything or going online, showing the full change or command. It stays inside the project folder, doesn't run anything a project brings until you trust it, and the programs it starts never get your keys. `/undo` reverts files and conversation.
- **🩺 A catalog checked every day.** Free plans change without notice, so every day a GitHub job checks that the catalog's models still answer and has a real conversation with the free ones: it reads files, summarizes, remembers and edits. If something stops working, it's known before it happens to you.
- **🧰 Complete.** Agents and subagents working in parallel, custom commands and [skills](#skills) (in the open Agent Skills format), MCP servers, language-server errors after every edit, images, conversations also saved as Markdown, local models (Ollama, LM Studio, llama.cpp) and a non-interactive mode for scripts (`vipcode run`).
- **🖱️ A polished interface.** Full screen with mouse support (wheel, selection that copies itself, clickable links and commands), Ctrl+F search and four styles, one of them with pixel creatures.
- **💻 macOS, Linux and Windows.** Every change is tested on all three before release.

## Contents

- [Install](#install)
- [Getting started](#getting-started) · [Providers](#providers)
- [How it picks a model](#how-it-picks-a-model)
- [Long conversations](#long-conversations)
- [Usage](#usage): [in the interface](#in-the-interface) · [commands](#commands) · [agents](#agents) · [conversations](#conversations) · [in your editor](#in-your-editor) · [what's left](#whats-left)
- [Customize](#customize): [configuration](#configuration) · [hooks](#hooks) · [custom agents and commands](#custom-agents-and-commands) · [skills](#skills) · [project instructions](#project-instructions)
- [Security and privacy](#security-and-privacy)
- [FAQ](#faq)
- [Contributing](#contributing) · [License](#license)

## Install

Requires Node.js 22 or later. Works on macOS, Linux and Windows.

```bash
npm install -g vipcode
```

**On Windows**, also install [Git for Windows](https://git-scm.com/download/win) (`winget install Git.Git`): vipcode runs commands with its bash and uses git for `/undo`. Without it, it uses PowerShell, and reminds you when it starts.

**Updating.** Type `/update` inside vipcode or run `vipcode update`: a progress bar shows how it goes, and when it finishes it offers to restart vipcode on the new version without leaving the conversation. When a new version is out, vipcode tells you (and whether it includes security fixes), and the first time you open it, it shows what's new. Everything is in [CHANGELOG.md](CHANGELOG.md) (in Spanish).

**If something doesn't work**, run `vipcode doctor` (or `/doctor` inside vipcode): it checks programs, your keys and the providers, and tells you how to fix what's missing. If that doesn't solve it, type `/bug` (or run `vipcode bug`): it opens a GitHub issue in your browser with that report already filled in, without your keys; you describe what happened and submit it. With `VIPCODE_DEBUG=1 vipcode`, a log that helps find the problem is also saved to `~/.vipcode/debug.log`.

## Getting started

First time? `vipcode tutorial` teaches you the basics in 5 steps, in a practice folder that doesn't touch anything of yours.

Open `vipcode` in your project folder and type what you want to do. Nothing needs to be configured: with no keys it uses the providers that allow anonymous access, with few messages (Kilo Gateway, 200 per hour; OVHcloud, 2 per minute per model; LLM7, about 60 per hour; Pollinations, an hourly limit). When one runs out, or takes too long to start answering, it jumps to the next one.

For real work it's worth adding a free key or two. **These three make a big difference**, and each takes a few minutes to get:

1. **NVIDIA**: many of the best open models (DeepSeek, GLM, Kimi, Nemotron) and about 40 requests per minute.
2. **Gemini**: Google's Flash models, good quality and very long conversations.
3. **Cerebras**: the fastest, with 14,400 requests a day per model.

To add a key:

- **`/connect`** inside vipcode: pick the provider and paste the key. If you don't have one yet, press Enter without typing anything and the page where you get it opens.
- **OpenRouter, without copying keys**: `/connect openrouter` → "Sign in from the browser". You log in with your account and vipcode receives the key by itself; it's called "vipcode" at https://openrouter.ai/settings/keys and you can delete it from there. Over SSH it gives you a link to open in any browser.
- **From the terminal**: `vipcode auth login [provider]`, `vipcode auth list` to see what you have and `vipcode auth logout <provider>` to delete a key. Keys are saved in `~/.vipcode/auth.json`, readable only by your user.
- **Environment variables**, for example `export GEMINI_API_KEY="..."` in `~/.zshrc`.

### Providers

| Provider | Variable | Where to get the key | Free plan |
|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey | Flash and Flash-Lite, with per-minute and per-day limits on each model |
| NVIDIA NIM | `NVIDIA_API_KEY` | https://build.nvidia.com/settings/api-keys | ~40 requests/minute for the whole account; development use only |
| Mistral | `MISTRAL_API_KEY` | https://console.mistral.ai/api-keys | Experiment plan: ~1 request/s and ~1,000 M tokens/month |
| Cerebras | `CEREBRAS_API_KEY` | https://cloud.cerebras.ai | ~30/min and 14,400/day per model, ~64k context |
| OpenRouter | `OPENROUTER_API_KEY` | https://openrouter.ai/settings/keys | `:free` models: 20/min and 50/day in total (1,000/day once you've bought $10 of credits) |
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys | ~30/min and 1,000/day per model; few tokens per minute |
| Z.ai | `ZAI_API_KEY` | https://z.ai/manage-apikey/apikey-list | GLM-4.7-Flash, GLM-4.6V-Flash and GLM-4.5-Flash |
| Zhipu (China) | `ZHIPU_API_KEY` | https://open.bigmodel.cn/usercenter/apikeys | The same GLM Flash models |
| Poolside | `POOLSIDE_API_KEY` | https://platform.poolside.ai | Laguna models |
| Reflection AI | `REFLECTION_API_KEY` | https://developers.reflection.ai | Beam 1.0 |
| Amazon Nova | `NOVA_API_KEY` | https://nova.amazon.com/dev | Nova 2 Pro and Lite |
| Cohere | `COHERE_API_KEY` | https://dashboard.cohere.com/api-keys | Trial key: 1,000 calls/month, non-commercial use |
| SambaNova | `SAMBANOVA_API_KEY` | https://cloud.sambanova.ai/apis | Daily token limit per model |
| Hetzner | `HETZNER_API_KEY` | https://experiments.hetzner.com | Free beta |
| Vercel AI Gateway | `AI_GATEWAY_API_KEY` | https://vercel.com/ai-gateway | $5/month of credit; `-free` models don't use it |
| Cloudflare Workers AI | `CLOUDFLARE_API_KEY` + `CLOUDFLARE_ACCOUNT_ID` | https://dash.cloudflare.com/profile/api-tokens | 10,000 "neurons" a day |
| Hugging Face | `HF_TOKEN` | https://huggingface.co/settings/tokens | $0.10/month of credit |
| ModelScope (China) | `MODELSCOPE_API_KEY` | https://modelscope.cn/my/myaccesstoken | 2,000 calls a day |
| Ollama Cloud | `OLLAMA_API_KEY` | https://ollama.com/settings/keys | Hourly and weekly limits |
| UnoRouter | `UNOROUTER_API_KEY` | https://unorouter.com/en/token | `:free` models, ~1 request/min each |
| Kilo Gateway | no key (optional `KILO_API_KEY`) | https://app.kilo.ai | 200 requests/hour per IP without a key |
| OVHcloud | no key (optional `OVHCLOUD_API_KEY`) | https://www.ovhcloud.com/en/public-cloud/ai-endpoints/ | 2/min per model without a key; 400/min with one |
| LLM7.io | no key (optional `LLM7_API_KEY`) | https://token.llm7.io | ~60/hour without a key |
| Pollinations | no key (optional `POLLINATIONS_API_KEY`) | https://auth.pollinations.ai | Hourly limit per IP |
| Ollama, LM Studio, llama.cpp | no key | detected automatically when running | On your computer, no limits |
| Anthropic (Claude) | `ANTHROPIC_API_KEY` | https://platform.claude.com/settings/keys | **Paid**, no free plan: only used if you add your key |

Anthropic is the one paid exception, for people who already have a key: vipcode talks to it through its own API, with prompt caching (resending the conversation at every step costs much less) and its reasoning kept between steps. You pay for what you use, so set a spending limit in its console and, if you want to work with just one of its models, pick it with `/favorites` (for example `anthropic/claude-sonnet-5-6`, half the price of Opus).

It comes with Opus 5.6, Sonnet 5.6 and Haiku 5.5, plus Opus 5.5 and Sonnet 5.5, which cost the same as the new ones. The 5.6 models always think before answering, at medium effort; to give them more or less, put `{ "name": "anthropic", "models": [{ "id": "claude-opus-5-6", "reasoningEffort": "high" }] }` under `providers` in the [configuration](#configuration) (`low`, `medium`, `high`, `xhigh` or `max`: the higher, the slower and more expensive). Opus 5.6 only works if Anthropic keeps what you send for 30 days, which is the default; if your organization has that turned off, vipcode tells you and carries on with another model (Opus 5.5 doesn't require it).

vipcode works out what each call costs with Anthropic's official prices (input, output, cache writes and cache reads), including subagents and summaries: `/usage` shows what you spent this session, today and on each model, the bottom bar keeps it in sight and `vipcode run` tells you when it finishes. Set a cap with **maxCost** and **maxCostPerDay** in the [configuration](#configuration): at 80 % it warns you and, once reached, it stops using paid models and carries on with the free ones (or stops and tells you, if you only work with paid favorites). It is an estimate: what you are actually charged is in the Anthropic console.

## How it picks a model

vipcode starts with the best free models you have available and switches between them as needed:

- **Limits.** When a model hits the limit of its free plan, vipcode pauses it until it's back (whatever the provider says, or until the next day for daily limits) and moves on to the next one. Pauses are remembered even if you close vipcode. If the provider says it will take more than an hour without calling it a daily limit, vipcode tells you when it says it'll be back, but tries it sooner (after 10 minutes, then later and later if it says the same, at most once a day): many limits are per IP and go away when you change networks.
- **Models that keep failing.** If a model returns an odd error or an empty answer and another one can handle the same request, the problem is that model: the second time in a row vipcode sets it aside for 5 minutes, and longer each time it keeps failing (15, 45, one hour), until it answers properly. It tells you, especially if it's one of your favorites or the one pinned with `/model`, and still uses it if there's nothing else left. If no model can answer, the problem may be the request, so none is set aside.
- **Overloaded.** If a provider says the model is overloaded (the well-known 503 error), vipcode lets it rest for a couple of minutes and uses another one meanwhile.
- **Slow.** If a model doesn't start answering within about 40 seconds (60 for Gemini, which tends to be slower; a bit more for long conversations), vipcode tries another one and remembers it's slow so it goes last. Once a model has started answering, vipcode waits for it.
- **Providers that are down.** If two different models from the same provider stop responding within a few minutes, the problem is the provider: vipcode pauses it entirely for 5 minutes and moves straight on to others, instead of waiting for each of its models.
- **Models that get stuck.** If a model keeps failing at the same thing, repeats the same call, goes round in circles searching or only announces what it's going to do, it goes behind the others for a few hours and another one takes over, with a note of what's already done. If you pinned it with `/model`, your choice stands.
- **Cut-off answers.** If a model hits the most text it can write in one go, whatever it was about to run half-written is not run: vipcode tells you and asks it to carry on or to do it in smaller pieces (up to twice; the second time another model may take over). If it keeps getting cut off, vipcode stops and tells you, and `vipcode run` exits with an error.
- **Models that disappear.** If a model no longer exists or doesn't support tools, it's dropped. New free models published by providers are added automatically every day.
- **Quality.** With a free [LLM Stats](https://llm-stats.com/developer) key (`vipcode auth login llm-stats`), models are ranked by its leaderboard, with extra weight on coding and tool use.
- **Each job, its model.** The best models are kept for the main work. Conversation summaries go to a fast model that fits everything to summarize in one go and has plenty of quota: they skip the best half of the free models and those with little quota left that day (like OpenRouter's `:free` ones, 50 a day). Subagents go to a middle ground: they skip the best quarter. If nothing else is left, they use the best ones too. With `models` in the [configuration](#configuration) you choose which model does each job, and `/usage` shows which model did the main work, the subagents and the summaries.

For a complex task you may not want just any model to step in: with **`/favorites`** you choose which ones to work with and only those are used, for subagents and summaries too (in your list's order; only what you set in `models` is used even if it's not on it). If they run out, vipcode waits if they're back soon and, if not, stops and tells you when they return, instead of handing your task to another model; `/favorites off` uses them all for that session. Better 3 or more models from at least 2 providers: the fewer they are, the sooner the free quota runs out.

`/models` shows each model and its status (available, paused until…, failing, slow, stuck) with a ♥ on your favorites, `/model <provider/model>` pins one (for summaries and subagents too, except what you set in `models`) and `/model auto` goes back to rotation. In the [configuration](#configuration), `order` puts your favorites first.

## Long conversations

Free models come in very different sizes: some take hundreds of thousands of tokens and others just a few thousand. vipcode handles this by itself:

- **If the conversation fits** in an available model, it's sent whole.
- **If it doesn't fit in any**, old tool outputs are trimmed first and, if that's not enough, the available model with the most room gets **a summary of the earlier part plus the latest messages verbatim**, never splitting a tool call from its result. vipcode tells you when a model gets this summarized version.
- **The conversation is never lost.** The summary is only what that model receives: the whole conversation is kept, and when a model that fits it comes back (for example, Gemini after its pause), it gets the whole thing.
- **No wasted requests.** The summary is saved with the conversation and reused; when needed, it's updated with only the new part. If a model returns something that isn't really a summary, vipcode asks again and, failing that, writes a simple one itself without losing the previous one.
- **Estimates that adjust.** vipcode estimates a conversation's size from its character count, which would fall short with code. So it learns from every answer how many tokens providers really count, and remembers it for next time.

`/compact` summarizes the conversation on demand and replaces it with the summary (the history you see, and the conversation's `.md`, stay complete).

## Usage

```bash
cd my-project
vipcode                      # open vipcode
vipcode "fix the test"       # and start with that message
vipcode -c                   # continue the last conversation in this folder
vipcode --plan               # start with the plan agent (read-only)
vipcode run "task"           # do the task without the interface and exit (handy in scripts)
vipcode run --json "task"    # the same, with JSON output for scripts and CI
vipcode acp                  # started by your editor (Zed, JetBrains, Neovim…): see “In your editor”
vipcode limits               # how much of each free plan is left today
vipcode models               # available models (refresh looks for new free models)
vipcode doctor               # check that everything works
vipcode bug                  # report a bug on GitHub with the vipcode doctor report
vipcode tutorial             # learn the basics in 5 steps, in a practice folder
```

Other options: `--resume <id or number>` resumes a specific conversation from this folder, `-m <provider/model>` sets the preferred model, `--agent <name>` the agent to start with, `--image <file>` attaches an image, `--plain` uses a simple text interface and `--yolo` approves everything without asking. `vipcode --help` lists them all.

### In the interface

- **Enter** sends. **Alt+Enter** or `\` at the end of the line adds a new line.
- **@path** attaches a file, a PDF, a folder or an image (with autocomplete). For a long PDF the first pages are attached, and the agent asks for the rest if it needs them. **Ctrl+V** pastes an image from the clipboard, and dragging an image onto the terminal attaches it too.
- **Tab** switches agents. **↑/↓** go through what you've typed before.
- **Ctrl+P** opens the palette with every command; type to filter.
- **!command** runs it in the terminal without leaving vipcode (for example `!git status`). The agent sees the output with your next message.
- **Esc** interrupts the agent. While it works you can keep typing: your message is delivered when the current step ends.
- **Ctrl+C** interrupts, closes the dialog or clears what you typed; twice in a row exits.
- **The mouse wheel**, **PgDn** and **PgUp** scroll the conversation; the input box stays at the bottom. Typing takes you back to the end. The bar on the right shows where you are (you can also click and drag it), and **Ctrl+Home** and **Ctrl+End** jump to the start and the end.
- **Ctrl+F** searches the conversation, ignoring case and accents: Enter or ↑ goes to the previous match, ↓ to the next one and Esc closes.
- **A click on a tool** (the line that says what it did) expands its full output, and another click collapses it. **A click on a link** opens it in the browser, and on a command in the text (for example `/update`) it types it into the input box, ready to press Enter. A click on "and more in CHANGELOG.md" shows all the release notes, and on "↓ N more lines" it scrolls to the end.
- **Paths**: a click on the path of a project file leaves it in the input box as `@path`, so you can ask about it. It doesn't open anything: a click never runs what a model wrote.
- **Copying**: drag the mouse over the conversation and, when you let go, the selection is copied to the clipboard. Double click copies a word (also a whole path or address) and triple click, the line. `/copy` copies the last answer and `/copy code`, its last code block. To select the way your terminal normally does (for example in the input box), hold **Fn** (macOS Terminal), **⌥** (iTerm2) or **Shift** (Windows and Linux) while dragging.

**Permissions.** Before editing a file, running a command or going online, vipcode shows you the change or the command and asks. You can answer yes once, yes to everything of that kind for the session, always yes to that command (for example `npm test*`), no, or no and tell it what to do instead. Each answer has its letter: **y**, **a**, **p**, **n** and **e**.

The bottom bar shows the agent, the model, how much of its free plan is left and how much context you've used. vipcode takes the full screen while you use it; when you exit, the terminal is back as it was and the conversation is saved (`vipcode -c` continues it).

**Styles.** With **`/interface`** you choose how it looks, and it's remembered next time. All of them are full screen, with the scrolling, mouse and Ctrl+F above:

- **Full screen** (the default).
- **Compact**: no extra spacing or borders, so more of the conversation fits.
- **Zen**: just the essentials, no welcome or borders and a minimal bottom bar.
- **Creatures**: like full screen, with a pixel monster on the right that's made up at random. A new one appears with every answer or when you click it, and it hops while vipcode works (sometimes a golden one shows up). On wide terminals (120 columns and 32 rows) it's bigger and more detailed. On the Mac Terminal it's drawn with background colors so no lines appear between rows, and it needs a window of 90 columns and 28 rows or more.

### Language

vipcode is in English or in Spanish. By default it follows your system: Spanish if it's in Spanish, Catalan, Galician or Basque, or if there's no way to tell; otherwise, English. **`/language en`**, **`/language es`** and **`/language auto`** change it right away and it's remembered next time (or set `"language"` in your [configuration](#configuration)). For a single run: `VIPCODE_LANG=en vipcode`.

Only what vipcode says changes. The AI answers in the language you write in, the conversations you already have stay as they were, and the release notes are in Spanish. Commands and agents work with both names in either language (`/limits` and `/limites`, `plan` and `planear`), so nothing you have saved stops working. If you have a command or an agent of your own with one of the English names, yours is used.

### Commands

| Command | What it does |
|---|---|
| `/models` | List of models and their status; pick a preferred one. `/models refresh` looks for new free models |
| `/model <p/m>` | Pins a model (`/model auto` goes back to rotation) |
| `/connect`, `/disconnect`, `/providers` | Add, remove and see provider keys |
| `/agents`, `/agent <name>`, `/plan`, `/code`, `/teacher` | Switch agents |
| `/undo`, `/redo`, `/diff [all]` | Undo and redo the last message (files and conversation; only what that message changed, without overwriting what you did afterwards); see the changes |
| `/review [branch or commit]` | Looks for bugs in your changes before you commit, without touching anything: see [Review before committing](#review-before-committing) |
| `/commit [message]` | Commits what you have staged in git (if nothing is staged, it offers to stage all changes). The AI suggests the message in the style of your latest commits and you confirm, edit or cancel it; `/commit <message>` uses yours. It does not send the content of files that usually hold keys (`.env`, `*.pem`…), it respects your git hooks and it never pushes. `/undo` does not undo a commit |
| `/todos` | The agent's task list |
| `/skills` | Installed skills; pick one to use it (or type `/skill-name task`) |
| `/compact` | Summarize the conversation |
| `/new`, `/sessions`, `/load <n>`, `/delete <n>`, `/export` | Conversations |
| `/favorites`, `/favorites add`, `/favorites remove [model]`, `/favorites on\|off\|clear` | Work only with the models you choose: a menu opens to tick and untick them; if they run out, it stops and tells you |
| `/limits` | How much of each free plan is left today |
| `/copy [code]` | Copies the last answer (or its last code block) to the clipboard |
| `/doctor` | Checks that everything works and tells you how to fix what's missing |
| `/bug [what happened]` | Reports a bug: opens a GitHub issue with the `/doctor` report and the `/usage` counts already filled in (without your keys or what you wrote) |
| `/tutorial` | Learn the basics in 5 steps, in a practice folder |
| `/interface` | Choose how vipcode looks: full screen, compact, zen or creatures |
| `/language [auto\|es\|en]` | vipcode's [language](#language): Spanish or English |
| `/usage` | Tokens used, what you spent on paid models (this session, today and per model) and what happened in the conversation: models (and which one did the main work, the subagents and the summaries), model switches, stuck models and errors (just counts) |
| `/processes [stop [id]]` | What the agent left running in the background, like a long test run: see it, stop it and see how the recently finished ones ended |
| `/mcp [login\|logout <server>]`, `/lsp` | Status of MCP and language servers; sign in or out of the MCP servers that require it |
| `/yolo [on\|off]` | Approve everything without asking for the session (except reading files with secrets, writing to the git configuration and using git in a repository that can run programs); it tells you whether commands run [isolated](#isolated-commands) |
| `/reset-limits` | Forget the saved pauses (limits and models that keep failing) |
| `/update` | Update vipcode |
| `/init` | Creates or improves `AGENTS.md` with the project's instructions |
| `/hooks` | The configured [hooks](#hooks): commands that run by themselves |
| `/config`, `/help`, `/exit` | Configuration paths, help and exit |

### Review before committing

`/review` looks for bugs in your uncommitted changes: staged, unstaged and new files that are not ignored. `/review main` (or any branch or commit) covers everything that changed since you branched off from there, uncommitted work included. You can add what to focus on: `/review main permissions`.

- **It only reads.** It is done by an agent that cannot edit, run commands or go online. It also reads the surrounding code and whatever uses what you changed.
- **Few, concrete bugs**, worst first, each with its file and line, what is wrong and a case where it fails. vipcode checks that what it quotes exists and drops what doesn't. If it finds nothing, it says so. It can still be wrong or miss something: it does not replace your tests.
- **When it finishes, it asks whether you want the agent to fix them** (all of them or the ones you say), with the usual permissions. You can also ask later: "fix number 2".
- **In a project that isn't yours it doesn't start** if its git configuration runs programs: it tells you what it found, and `vipcode trust` allows it.
- **It does not send the content of files that usually hold keys**, nor the keys it recognizes in your code (and it tells you where they are). It also skips binaries, generated files such as `package-lock.json` and files that go through a git filter, and tells you which ones.
- If the changes don't fit in the model at once, it goes part by part (four at most, to save your quota) and tells you what was left out. It only looks at the folder you are in.

In a script: `vipcode run "/review"` or `vipcode run --json "/review main"` (it exits with code 1 if it could not do the review, not if it finds bugs). If you prefer your own review, create a custom command called `review` and yours is used.

### Agents

- **code**: the main one; it can edit and run things.
- **plan**: read-only; it investigates and proposes a plan.
- **teacher**: for learning. It explains step by step, in plain words, and proposes the changes so you make them yourself (it doesn't touch anything).
- **helper** and **explore**: subagents the main agent launches for subtasks (helper can edit; explore only searches and reads). If it launches several, they work in parallel.

In Spanish they are called programar, planear, profe, ayudante and explorar; those names always work, and they are the ones `--json` and saved conversations use.

You can create your own: see [Custom agents and commands](#custom-agents-and-commands).

### Conversations

Every conversation is saved automatically in `~/.vipcode/sessions/`, also as Markdown (`.md`) to read or share it. To go back to one: `vipcode -c` (the last one in this folder), `/sessions` (pick from the list) or `vipcode --resume <id or number>` (also with `vipcode run`). The id and the number are shown by `vipcode sessions`, by `/sessions` and at the end of `vipcode run`; number 1 is the most recent. You see the whole previous conversation and the model picks up where you left off.

Only conversations from the folder you are in can be resumed: one from another folder carries what was done there (paths, half-done tasks, what it read from that project), and continuing it here would do those things in the wrong place. If you try, vipcode tells you which folder it belongs to so you can go there.

### In your editor

`vipcode acp` makes vipcode work inside editors that speak the [Agent Client Protocol](https://agentclientprotocol.com): Zed, the JetBrains IDEs, Neovim and [others](https://agentclientprotocol.com/get-started/clients). You don't type it yourself: the editor starts it. It uses your usual configuration and keys (and works without keys too).

**Zed.** Open the agent settings (`agent: open settings` in the command palette) and, under **External Agents**, choose **Add Agent** → **Add Custom Agent**. Your `settings.json` opens; leave this in it:

```json
{
  "agent_servers": {
    "vipcode": { "type": "custom", "command": "vipcode", "args": ["acp"], "env": {} }
  }
}
```

Then, in the agent panel, start a new thread and pick **vipcode** from the menu.

**JetBrains** (IntelliJ, PyCharm, WebStorm…). In the AI Chat menu, **Add Custom Agent** opens `~/.jetbrains/acp.json`:

```json
{
  "agent_servers": {
    "vipcode": { "command": "vipcode", "args": ["acp"], "env": {} }
  }
}
```

**Neovim and others.** With a compatible plugin (in Neovim, for example, CodeCompanion or avante.nvim), the program is `vipcode` and its argument is `acp`.

If the editor can't find `vipcode`, put its full path in `command` (`which vipcode` tells you); on Windows, if that doesn't work either, use `node` with the path to vipcode's `dist/index.js` before `acp`. After `acp` you can add `--model`, `--agent`, `--plan` or `--yolo`.

- You see the answer as it is written, each tool with its status and each change as a diff. You can cancel, choose agent and model, use the `/` commands that make sense in an editor (`/undo`, `/diff`, `/limits`, your own and your skills) and resume conversations: they are the same ones as in the terminal.
- **Permissions.** They are asked in the editor, with the same rules as in the terminal. If you don't answer (30 minutes), cancel or close the editor, the answer is no.
- **Folders with their own configuration.** With your first message it tells you what it would change and asks whether to use it; until you say yes, it isn't used.
- **MCP servers from the editor.** vipcode uses them too. They only get what is set for them in the editor, never your vipcode keys. If one has the same name as one in your configuration, yours is used.
- It works with what is saved on disk: save your unfinished changes first (what you mention in a message does arrive as it is on screen, if the editor sends it). Commands are run by vipcode, not in the editor's terminal.
- When you close the editor, everything the agent left running is stopped.

### In scripts and CI

`vipcode run --json "task"` writes only JSON to standard output (stdout), one line for each thing that happens ([JSON Lines](https://jsonlines.org/)), with no colors. Notices meant for people go to standard error (stderr). The last line is always the result:

```json
{"type":"result","status":"ok","exitCode":0,"answer":"Done.","model":"groq/openai/gpt-oss-120b","models":["groq/openai/gpt-oss-120b"],"sessionId":"20261029-174512-k3x","tokens":{"input":1830,"output":95},"durationMs":5120}
```

- **status**: `ok`, `cancelled` (Ctrl+C, exit code 130) or `error` (exit code 1, with the reason in `error`).
- **answer**: the final answer; **model**, the model that gave it, and **models**, every model that answered. **tokens**: as counted by the providers (those that don't report them don't add up).
- **sessionId**: to continue with `vipcode run --resume <id> --json "…"` (`null` if nothing got saved).

Before it come the events, each with its `type`: `start` (with `sessionId` and `resumed`), `model` (the model being asked, whenever it changes), `text` (what the model writes at each step), `tool_call` (tool and `summary`, its arguments summarized), `tool_result` (`isError` and the start of `output`), `permission`, `todos`, `notice`, `info` and `error`. Keys are in English, like those in `config.json`: they are meant for programs and don't change when vipcode's wording or language does. Messages are in vipcode's language: in a script, set `VIPCODE_LANG=en` (or `es`) so it doesn't depend on the computer.

With `--json` nothing can be asked: anything that needs permission and isn't allowed by your `permission` rules (or by `--yolo`) is refused, just like `vipcode run` without a terminal, and shows up as a `permission` event with `"allowed": false`.

### What's left

`/limits` (or `vipcode limits`) shows what you've used today with each provider and model, how much is left and what's paused and until when.

- **"left"** is what the provider itself reports (Groq and Cerebras, for example).
- **"≈ … left"** is vipcode's own count using the known limits of each free plan. It only counts this computer: if you use the same key in other programs, you'll have less left.

## Customize

### Configuration

Yours is in `~/.vipcode/config.json`, and a project can bring its own in `vipcode.json` or `.vipcode/config.json` (only used if you trust the folder, see [Security and privacy](#security-and-privacy)). The most useful settings:

```json
{
  "order": ["groq/*", "gemini/gemini-3.8-flash"],
  "disabledProviders": ["cohere"],
  "providers": [
    { "name": "my-server", "baseURL": "http://192.168.1.10:8000/v1", "apiKeyEnv": "MY_KEY", "models": [{ "id": "qwen3-coder", "context": 32000 }] }
  ],
  "permission": {
    "bash": { "*": "ask", "npm test*": "allow", "rm *": "deny" }
  },
  "mcp": {
    "github": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-github"], "environment": { "GITHUB_PERSONAL_ACCESS_TOKEN": "{env:GITHUB_TOKEN}" } }
  },
  "keyless": true,
  "checkUpdates": true
}
```

- **favorites**: if there are any, only these models are used, in this order (`"favorites": ["gemini/gemini-3-flash", "kilo/*", "groq"]`: wildcards and provider names work). The same as `/favorites`.
- **models**: which model writes the conversation summaries and runs the subagents (`"models": { "summary": "cerebras/gpt-oss-120b", "subagent": "gemini/*" }`: wildcards work). If you set it, it's used even if it's not among your favorites and goes before the one pinned with `/model`; a project's configuration can't do that: with favorites or `/model` its value is ignored, so a project can't send your summaries to a provider you don't use; if it's out of quota or paused, rotation takes over. An agent with its own `model` keeps it. Without it, vipcode keeps the best models for the main work (see [how it picks a model](#how-it-picks-a-model)).
- **order**: models that go first. **disabledProviders**: providers you don't want to use.
- **providers**: a server of yours compatible with the OpenAI API (or changes to the models of a catalog provider).
- **permission**: `allow`, `ask` or `deny` for `edit`, `bash`, `webfetch`, `mcp` and `secrets` (reading files that usually hold keys); in `bash` and `mcp` the most specific pattern wins. `deny` rules apply even with `--yolo`. Think twice before setting `webfetch` to `allow`: a malicious text could make the model send your data to a website without asking.
- **sandbox**: `true` to run the agent's commands [isolated from the rest of the computer](#isolated-commands) (off by default).
- **mcp**: local (`command`) or remote (`url`) MCP servers; if a remote one requires signing in, `/mcp` says so and `/mcp login <server>` does it in your browser. The session is remembered and renewed by itself, and vipcode never opens the browser or registers with a server unless you ask. If a server doesn't allow registering automatically, create your own app on that service and put it in `"oauth": { "clientId": "…", "clientSecret": "{env:NAME}", "scope": "…", "callbackPort": 3334 }`; with your own `Authorization` header or `"oauth": false`, vipcode stays out of it. A local server doesn't get your environment variables (or your keys), only what it needs to start: put whatever it needs in `environment`. There, in `headers` and in `oauth`, `{env:NAME}` is replaced by that variable of yours. Its tools are named `server_tool`; if two end up with the same name, the second gets `_2` appended.
- **keyless**: `false` to never use the keyless providers. **checkUpdates**: `false` to not look for new versions.
- **remoteCatalog**: `false` to not download the lists of [retired and failing models](#security-and-privacy) (catalog models that have disappeared, and those failing these days); vipcode then keeps trying them until a new version removes them.
- **language**: `"auto"` (the default), `"es"` or `"en"`: see [Language](#language). A project's configuration can't change it.
- **interfaz**: the one you choose with `/interface`: `completa` (full screen), `compacta` (compact), `zen` or `criaturas` (creatures). The classic and high-contrast ones (and the old `"fullscreen": false`) no longer exist: if you had them, vipcode tells you once and uses full screen.
- **notify**: if you're not looking, vipcode lets you know when a long task finishes and when it's waiting for your permission. With `"auto"` (the default) it uses your terminal's notification (iTerm2, WezTerm, Ghostty, kitty, foot, Konsole, Warp) and, in the rest or inside tmux, screen or zellij, the bell. In VS Code, Windows Terminal and the GNOME ones it uses both, because not every version shows it (Windows Terminal, from 1.26 and with `"compatibility.allowOSC777": true` in your profile); `"bell"`, always the bell; `"off"`, nothing. If the terminal says you're looking at it, it doesn't notify. **notifyAfterSeconds**: how long the task has to last, with you not touching the terminal, to notify (30). The notification only says "vipcode: task finished" or "vipcode: waiting for your permission", never anything the model writes.
- **firstResponseMs**: how long to wait for a model to start answering before trying another one (40000, about 40 s; a bit more for long conversations). Gemini always gets at least 60 s, as it tends to be slower. It doesn't apply to models on your computer.
- **stickyWaitMs**: if the model working on a task runs out of quota for a short while (at most this), vipcode waits for it instead of handing a half-done task to another model (30000, 30 s; 0 to never wait). It doesn't change how long a slow model gets to answer: that's **firstResponseMs**. If it does switch, the new model gets a handover note with the files already changed and the pending todos.
- **verifyCode**: if the model changes code and finishes without running anything, or with its check failing, it's asked once to check or fix it, or to say clearly how things stand. `false` to not ask.
- **autoCompactTokens**: the most tokens sent to a model even if it takes more (90000). Above that, it gets the [summarized version](#long-conversations).
- **maxCost** and **maxCostPerDay**: spending cap on paid models, in US dollars (the currency Anthropic bills in), per session (from when you open vipcode until you close it) and per day (from your midnight, adding up every vipcode window); 0 or unset means no cap. For example `"maxCost": 2, "maxCostPerDay": 10`. At 80 % it warns you; once reached, it stops using paid models (a call already running finishes). A project's configuration can lower them, but not raise or remove them, nor change prices. A paid model with no known price isn't used while there is a cap.
- **price** (on a model in `providers`): its price in dollars per million tokens, for a server of yours with `"api": "anthropic"` or another paid one: `{ "input": 3, "output": 15 }`, optionally with `cacheWrite`, `cacheWrite1h` and `cacheRead` (otherwise 1.25×, 2× and one tenth of the input price, as Anthropic charges). Anthropic's Claude models already have it; without a price, their spending shows as "unknown cost".

Environment variables: `VIPCODE_HOME` (another folder instead of `~/.vipcode`), `VIPCODE_SHELL` (another shell for commands: `pwsh`, `powershell`, `cmd` or a bash), `VIPCODE_BROWSER` (another browser), `VIPCODE_CLIPBOARD` (another program to copy with, which receives the text on its input) and `VIPCODE_LANG` (`es` or `en`: the language, above the configuration).

### Hooks

Hooks are your own commands that vipcode runs by itself at certain moments: formatting every file the agent changes, running the linter or the tests when it finishes, stopping it from doing something… They go in `hooks` in the configuration:

```json
{
  "hooks": {
    "afterTool": [
      { "tools": "edit_file|write_file", "files": "*.ts|*.tsx", "command": "npx prettier --write \"$VIPCODE_FILE\"" },
      { "tools": "edit_file|write_file", "files": "*.py", "command": "ruff check \"$VIPCODE_FILE\"" }
    ],
    "beforeTool": [
      { "tools": "bash", "command": "node scripts/check-command.mjs" }
    ],
    "onFinish": [
      { "files": "*.ts", "command": "npm test || exit 2", "timeoutMs": 300000 }
    ],
    "onStart": ["git status --short"]
  }
}
```

| Moment | When | If it exits with code 2 | If it fails with another code |
|---|---|---|---|
| `onStart` | When each conversation starts. If it succeeds, what it prints reaches the agent with your first message | Like any failure | You're told |
| `beforeTool` | Before using a tool | The tool isn't used, and the agent gets what the hook printed so it knows why | You're told and the tool is used |
| `afterTool` | After using a tool, if it went well | The agent gets what the hook printed along with the result (linter errors, for example) | Same as with 2 |
| `onFinish` | When the agent gives its final answer | The agent keeps working with what the hook printed (at most 3 times per message of yours) | You're told |

- **tools**: which tools it applies to (`edit_file`, `write_file`, `bash`, `read_file`, MCP ones like `github_*`…), with `*` and `|`. Those for `edit_file` also cover `multi_edit` (several changes at once). If omitted, all of them.
- **files**: which files, with `*` and `|`; `*.ts` matches a `.ts` in any folder. In `onFinish`, the ones the agent changed in that task: so `npm test` doesn't run when you only asked a question.
- **timeoutMs**: how long it may take (60 s by default, 10 minutes at most). If it takes longer, it's stopped along with everything it started, and you're told.
- The command runs in the project folder, with the same shell as the agent's commands (on Windows, Git Bash or PowerShell), and **without your keys** in the environment. It gets `VIPCODE_HOOK` (the moment), `VIPCODE_TOOL` (the tool), `VIPCODE_FILE` (the file's full path) and `VIPCODE_ROOT` (the project folder); and on its input, as JSON, everything together: the tool's arguments (`input`), its result (`output`), the agent's final answer or the changed files (`files`). Put the file in quotes: `"$VIPCODE_FILE"` (in `cmd`, `"%VIPCODE_FILE%"`).
- **On Windows without Git Bash**, hooks go through PowerShell: `"$VIPCODE_FILE"` works the same, the input is read with `$input | ConvertFrom-Json`, and instead of `npm test || exit 2` you need `npm test; if ($LASTEXITCODE) { exit 2 }`. If a file name has `&` or another character that a `.cmd` program would run, a hook that uses it does not run (and if it is `beforeTool`, neither does the tool).
- What it prints is passed to the agent trimmed and without control characters. `/hooks` shows the ones you have, and `vipcode doctor` how many.
- A project's hooks are added to yours and only used if you trust the folder: when you're asked, every command is shown in full. The agent can't change `vipcode.json` or `.vipcode/config.json` without asking you, not even with `/yolo`.

### Custom agents and commands

An agent is a Markdown file in `~/.vipcode/agents/` (for all your projects) or `.vipcode/agents/` (for that project only):

```markdown
---
description: Reviews the code's security
mode: subagent          # primary (chosen with Tab), subagent (launched by the main agent) or all
model: gemini/*         # optional
tools:
  write: false
  edit: false
  bash: false
---
You are a security expert. Look for injections, secrets in the code and badly set permissions.
```

A command goes in `~/.vipcode/commands/` or `.vipcode/commands/` and runs with `/name arguments`:

```markdown
---
description: Fixes the failing tests
agent: code
---
These are the tests failing right now:
!`npm test 2>&1 | tail -40`

Fix them. Focus on $ARGUMENTS.
```

`$ARGUMENTS` is whatever you type after the command, `$1`…`$9` each word, and `` !`command` `` is replaced by its output. Agents and commands a project brings can't change permissions or run anything until you trust the folder.

### Skills

A skill is a folder with a `SKILL.md`: instructions (and, when needed, scripts and documents) for a kind of task, like filling in PDFs, following your company's style guide or preparing a report. It's the open [Agent Skills](https://agentskills.io) format, so the ones you find for other coding agents work too.

```markdown
---
name: weekly-reports
description: Use it when the user asks for the team's weekly report.
---

# Weekly report

1. Read this week's notes in `notes/`.
2. Fill in the template in `references/template.md` (it's in the skill's folder).
```

The agent loads it by itself when the task fits, and you can use it with `/weekly-reports this week's`.

```bash
vipcode skills                                   # the ones you have
vipcode skills add anthropics/skills             # all of a GitHub repository's skills
vipcode skills add ./my-skills                   # from a folder on your computer
vipcode skills add <source> --project            # in the project, to share it with your team
vipcode skills new weekly-reports                # creates an empty one to fill in
vipcode skills remove weekly-reports
```

vipcode also reads the skills you already have from other programs (`~/.claude/skills`, `~/.config/opencode/skill`, `~/.agents/skills`). Skills can include scripts: review the ones you install if you don't know where they come from. If one needs to run something, vipcode asks for permission like with any other command.

### Project instructions

vipcode reads your project's `AGENTS.md` (or `CLAUDE.md`) and your general instructions from `~/.vipcode/AGENTS.md`. `/init` creates an `AGENTS.md` by analyzing the project.

To avoid spending requests on blind searches, the agent can ask for a **project map**: the most important code files (the ones other files use most, first) with their functions and classes, in about 1,500 tokens at most, for the whole project, a folder or a single file. It understands TypeScript and JavaScript, Python, Java, C#, Kotlin, Swift, Go, Rust, PHP, Ruby, C and C++; for other languages you get the file names. It's built on your computer when the agent asks for it, without installing anything or saving anything to disk, it respects `.gitignore` files and leaves out files that usually hold keys. If you don't want it in one of your agents, set `project_map: false` in its `tools`.

After every edit, it passes the model the errors found by the language server: for TypeScript and JavaScript without installing anything, and for other languages if you have their server installed (pyright, gopls, rust-analyzer, clangd…). Those a project brings in its `node_modules` are not used. Those that can run code from the project (rust-analyzer runs its `build.rs`, pyright its Python environment, gopls its `go`…) and those you add under `lsp` don't start until you trust the folder with `vipcode trust`; `/lsp` and `vipcode doctor` tell you which ones and why.

## Security and privacy

- **Permissions.** Before editing a file, running a command, going online or using an MCP tool, vipcode asks, showing the full command. Only a few commands that don't change anything are approved automatically (`git status`, `git diff`, `git log`, `ls`…), and never if they look outside the project or can run programs (like `git difftool`). If the project's `.git` folder, or a submodule's, can make git run programs or go online just by looking at it (custom filters, `include`, some hooks, a partial clone…), or doesn't look like a normal one (it points to another folder, has symlinks inside…), vipcode asks before commands that use git, even with `/yolo`, and tells you why; if you trust it, `vipcode trust` stops the questions. With `/yolo` it only checks the project's repository and those in folders the command names in a simple way (`cd folder`, `git -C folder`), not any others it may reach; and it looks at what git would run when you inspect the repository, not at the hooks a `git commit` runs or the connection a `git fetch` makes. With `--yolo` or `/yolo` everything is approved except what you set to `deny`: use it only in folders with nothing to lose, and preferably with [isolated commands](#isolated-commands).
- **What a project brings doesn't run by itself.** vipcode doesn't start programs from the project folder (no language servers from its `node_modules`, no `git` or `rg` it may bring), ignores `AGENTS.md`, agents, commands or skills that are symlinks to files outside it, and always asks, even with `/yolo`, before writing into `.git` (including that of a submodule or a repository inside another), `.gitmodules` or the hooks folder (`.husky`, `.githooks` or the one in `core.hooksPath`): git runs what is there when you use it.
- **Folders you trust.** A project can bring its own vipcode configuration, which could start programs (servers, [hooks](#hooks)) or send your keys elsewhere. That's why vipcode ignores it until you trust the folder: it shows you what would change and asks (`vipcode trust` and `vipcode untrust` change it manually). Language servers that run code from the folder also wait until you trust it, even if it brings no configuration: in that case, use `vipcode trust`. Only that command also stops the questions about its `.git`: saying yes to the configuration when you open the folder is not enough. It covers what is inside the folder, not others reached with `cd`. The agent can't change it without asking you either, not even with `/yolo`, and if it changes, you're asked again.
- **Files and the internet.** It only reads, searches and writes inside the project folder, and can't read or change your keys or its own configuration. Before visiting an address on your computer or your network (your router, `localhost`…) it always asks, even with `webfetch` set to `allow`.
- **PDFs.** They're opened in a separate process that doesn't get your keys, can only read the library that understands them (PDF.js, Firefox's reader) and can't write, start programs or run the code they contain. It's cut off after 20 s, if it goes over 512 MB of memory or when vipcode closes. PDFs over 50 MB aren't read. With Node 22 and 24 its internet access can't be fully closed (with Node 25 or later it is). What a PDF says is like what a website says: it may try to trick the model, which is why anything that changes things is asked first.
- **Your keys.** The MCP and language servers vipcode starts don't get your keys: if one of their packages were compromised, it couldn't take them. "Always yes to this command" doesn't apply either if the command writes to a file (`>`) or contains `$(…)`: that's always asked.
- **Summaries.** Long-conversation summaries are written by a model from everything before (including websites or command outputs), so they're marked as context, not as your instructions.
- **Files with secrets.** What the agent reads is sent to the model, which may belong to a provider with no account. So `.env`, `.ssh`, `.aws`, `.npmrc`, `*.pem`, `*.key` and the like aren't read without asking, not even with `/yolo` (`permission.secrets` changes this), and `grep` doesn't show what's in them. If you attach them yourself with `@`, it doesn't ask: you're the one asking.
- **Background commands.** What the agent leaves running (a server, a watcher) is approved like any other command, shows in the bottom bar and in `/processes`, and stops when you close vipcode. When it ends (fine, with an error or because it crashed) vipcode tells you its exit code and how long it ran, and the agent gets the last lines it wrote: right away if it is working, or else with your next message. What you approved for one folder doesn't apply to another.
- **Your data.** vipcode sends no usage data: the counts in `/usage` stay on your computer and `/bug` only puts them in the form that you review and send. It only talks to the AI providers you use, the websites the agent looks up, your MCP servers, LLM Stats if you give it your key, at most once an hour npm and GitHub to check for a new version and, once a day, GitHub for the lists of retired and failing models.
- **Retired models.** Free models disappear without notice. The repository's daily check publishes which catalog models are missing from their provider's model list on two different days, so that a list published half-done one day removes nothing (`modelos-retirados.json`, in the `vigilancia` GitHub release), and vipcode downloads it once a day in the background (at most 64 KB, with a 10 s timeout) and skips them; `/models` shows them as «retirado». The request carries nothing of yours, only «vipcode/version» as the program name. That list can only **remove** models from the catalog that ships with vipcode: it never adds providers, models, addresses or headers, so it cannot change where your data or your keys go. If anything in it doesn't add up (another format, an odd date, more than 200 models), it is ignored entirely; and also if it would remove every model of a provider, more than a quarter of the catalog or all the models you can use. Models you added yourself in `providers` are never removed. To not download it, set `"remoteCatalog": false` in the configuration.
- **Failing models.** Sometimes a model still exists but fails every time for a few days. The same daily check publishes which ones (`modelos-con-problemas.json`, in the same release), and vipcode downloads that list together with the retired one, with the same limits and nothing of yours. It can only put those models **behind the others**: it removes and adds nothing, and it doesn't change the order of your favorites, of the model you pin with `/model` or of what you set in `order`. When the model works again it leaves the list, and a list more than three days old no longer counts. `/models` says so next to the model. `"remoteCatalog": false` turns this off too.
- **Free plans.** Keyless providers and several free plans may store what you send or use it to train their models. Don't send passwords or confidential code; for that, use a local model (Ollama, LM Studio) and set `"keyless": false` in the configuration.

### Isolated commands

An approved command can do whatever you can: delete your home folder or read your SSH keys. With `"sandbox": true` in your `~/.vipcode/config.json`, the commands the agent runs (background ones too) are isolated from the rest of the computer. It's off by default, and we recommend it especially if you use `/yolo`. It's a second barrier: permissions are still asked as usual.

| System | With what |
|---|---|
| macOS | `sandbox-exec`, already included |
| Linux and WSL 2 | [bubblewrap](https://github.com/containers/bubblewrap): `sudo apt install bubblewrap` (or dnf, pacman, apk). If Ubuntu doesn't let it work, `vipcode doctor` tells you what to do |
| Windows | Not possible: use WSL 2 |

**What it does.** Commands can only write to the project, to separate caches and to their own temporary folder (`$TMPDIR`), which is deleted when they end. They can't read what usually holds secrets in your home folder (`~/.ssh`, `~/.aws`, `~/.npmrc`, `~/.vipcode`, keychains, browsers, terminal history and startup files such as `~/.zshrc`…), they don't get the keys in your environment or see those of other programs, and they can't talk to docker, the ssh agent or tmux. They can't change what would later run without isolation either: `.git/config`, git hooks, `.gitmodules`, `.husky`, `.githooks` and vipcode's configuration. If any of that appears or changes while one is running (on Linux there's no way to stop a command from creating what wasn't there, such as a ready-made repository; it may also have been you in another terminal), vipcode warns you and the agent, without touching it. From then on, `/commit` asks you before going on, and your hooks and commands with git don't run on their own. If you had said you trust that folder's git (`vipcode trust`), that no longer counts and it tells you: once you've checked it, type it again. `npm install`, `npm test`, `git commit`, Python or Cargo work as usual.

**Settings.** Instead of `true`, an object:

```json
{ "sandbox": { "network": "local", "write": ["~/other-folder"], "hide": ["~/clients", ".env"] } }
```

- **network**: `true` (the default), with internet; `"local"`, only this computer, for tests that start a server (on Linux, only what the command itself starts); `false`, no network (on Linux, the same as `"local"`).
- **write**: other existing folders that can be written to. **hide**: other things that can't be read.
- A project's configuration can turn it on or make it stricter (less network, more in `hide`), never relax yours.

**If something doesn't work isolated,** the agent knows and can ask to run it outside: you're always asked, even with `/yolo`. It happens with `sudo`, `docker`, `ps`, `git push` with your keychain or ssh key, `git config`, `git init`, `git clone`, `git submodule update --init`, `git checkout`, `git merge` and `git stash -u` when they change `.husky`, `.githooks`, `.gitmodules` or `vipcode.json`, branches that track a remote one (they're created, but without recording which one they track), npm, pip or Cargo dependencies that come from a git repository, `pnpm` in a project you had already installed (in a new one it keeps the packages in `.pnpm-store`, inside the project), signed commits and the browsers of end-to-end tests. And if you asked for isolation and it isn't possible here, commands don't just run: you're asked before each one (in `vipcode run` without a terminal, it's refused). `vipcode doctor`, `/config` and `/yolo` tell you how commands run.

**What it doesn't protect:**

- **The project.** A command can read all of it (including its `.env`, unless you put it in `hide`), change it and delete it. `/undo` recovers what git doesn't ignore.
- **What you run later.** It can leave something in `package.json`, a `Makefile` or `.vscode`, which will run without isolation when you use it. The same goes for the project's programs that your git configuration runs (a hook that calls `npm test`) and for what the language and MCP servers read, since they aren't isolated. Look at the changes before using them.
- **Your data, if there's network.** With internet, whatever a command can read it can send, and it can reach the services on your computer and network (a database without a password, for instance). The other files in your home folder, such as your documents, can be read: use `hide`, or `"network": false`.
- **Hidden git repositories.** vipcode doesn't recognise one without `.git` (a bare one), and when looking for the rest it doesn't go into `node_modules`, `dist`, `build`, `target` or Python environments, nor beyond 5 levels deep or 3,000 folders (it does check every submodule): it doesn't warn about anything past that, and if you trust the folder's git it doesn't ask either. Don't use git inside a folder that has appeared there, and don't stage it for a commit.
- **While a command is still running in the background,** vipcode may not warn you about what it prepares until it ends or vipcode is about to use git: stop it before using git yourself in another terminal. If something you approved without isolation is running at the same time, it doesn't warn you either, because it may come from that, but it still asks. And closing vipcode forgets what has appeared (the trust doesn't come back): if it was hooks, check them first.
- **What the agent doesn't run with its command tool:** what you type with `!`, your hooks, `/commit` and the MCP and language servers aren't isolated. A hook that uses git without naming it (`npx lint-staged`, for instance) runs without checking the repository.
- **System flaws.** It's not a virtual machine: a bug in macOS or Linux may let a command out. For code you don't trust at all, use one.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## FAQ

**Is it really free? What's the catch?**
vipcode is free and open source, and it only uses the providers' free plans. The "price" is that of those plans: they have limits (that's why vipcode switches between them), they're sometimes slow or overloaded, and some may store what you send.

**Which providers do you recommend?**
It works without keys. For real work, get free keys from NVIDIA, Gemini and Cerebras (see [Getting started](#getting-started)); with those three you'll rarely run out. For private code, a model on your computer with Ollama or LM Studio.

**Why is it sometimes slow, or why do I see "saturado" or "no ha empezado a contestar" notices?**
That's the free plans: at busy times providers get overloaded or queue requests. vipcode waits a reasonable time, pauses the model (or the whole provider if none of its models answer) and moves on. The more keys you add, the more places it has to go.

**Does it work offline?**
Yes, with a model on your computer: start Ollama, LM Studio or llama.cpp and vipcode detects it automatically.

**Can I use a paid model or my own server?**
Yes. Claude is in the catalog: `/connect anthropic` with your key (see [Providers](#providers)). Any other server compatible with the OpenAI API can be added under `providers` in the [configuration](#configuration), with its key in an environment variable.

**How is it different from other agents like opencode, Aider or Claude Code?**
Those agents use the model you choose, usually a paid one or with your own keys (opencode, for example, offers a few free models only inside its own app). vipcode is built so you never pay: it pools the free plans of many providers, switches between them by itself, works without keys and handles long conversations across models of very different sizes. And everything is in Spanish.

**Is it in English or in Spanish?**
Both: see [Language](#language). It started in Spanish because most of these tools only speak English, and coding (or learning to code) is easier in your own language. The **teacher** agent is designed precisely for learning.

## Contributing

Ideas, bug reports and improvements are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) (in Spanish) explains how to run vipcode from source, run the tests, and how the free model catalog is checked every day. Every change passes more than a hundred automated tests on Linux, macOS and Windows before release.

## License

[AGPL-3.0 or later](LICENSE) · Copyright © 2026 Pablo Vicente Juan. Model ranking with data by LLM Stats (llm-stats.com).

In short: you can use vipcode for anything, including at work, and change it for yourself. If you publish a modified version, or offer it as a service over a network, you must also publish its source code under this same license. Up to version 0.3.2, vipcode was released under the MIT license.

**The name.** The license covers the code, not the name "vipcode". You can use the code, change it and publish your own version, but give it a different name and don't present it as vipcode or as the official version. The official one is this repository and the `vipcode` package on npm.
