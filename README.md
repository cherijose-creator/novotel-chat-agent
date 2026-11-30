# Novotel chat agent (sample)

A sample support chatbot, "Nova", for Novotel, a fictional mobile and home fibre provider. Everything uses mock data.

| Step | Status | Where |
|---|---|---|
| 1. Use cases | Done | `step1-use-cases.md`, `site/index.html` |
| 2. Knowledge base | Done | `knowledge/` |
| 3. Mock tools | Done | `backend/tools.js`, `backend/mock-data.js` |
| 4. System prompt and guardrails | Done | `backend/system-prompt.js`, `backend/guardrails.js` |
| 5. Agent loop and chat UI | Done | `backend/agent.js`, `backend/server.js`, chat widget in `site/index.html` |
| 6. Testing | Done (35 of 37 pass on Haiku) | `tests/` |
| 7. Staged launch | Next | |

## Run it

You need Node.js (the LTS version from nodejs.org) and a Claude API key. In Terminal, in this folder:

```
npm install
npm start
```

The first time, it asks you to paste your API key and saves it in a `.env` file here (never committed). Then:

Open http://localhost:3000 and click "Chat with Nova". Sign in as a sample customer (the code is always 123456):

| Mobile or account | Customer | Try |
|---|---|---|
| 0400 111 222 / NV-100234 | Alex, account holder | "Why is my next bill higher?", "Upgrade me to Unlimited" |
| 0400 111 999 | Riley, authorised user | "Change my plan" (should be refused) |
| 0400 333 444 / NV-100587 | Sam, overdue, out of data | "My internet is down", "Add 10 GB", "Can I pay in parts?" |
| 0400 555 666 / NV-100912 | Jordan, new SIM | "Activate SIM 8961000000000004471", "I'm going to Japan" |

Settings (optional): `NOVA_MODEL` (default `claude-haiku-5-5` to keep this demo cheap; `claude-opus-5-5` gives the best answers), `NOVA_EFFORT` (default `low`), `PORT` (default 3000), `NOVA_DEBUG=1` to log tool calls and token usage.

When the page is opened anywhere else (for example the hosted preview), the widget falls back to scripted sample replies.

## How it works

- `backend/agent.js` runs the loop: it sends the conversation to Claude with the 27 tools, runs any tool calls through the guardrails, sends the results back, and repeats until Claude replies. The system prompt and tools are cached, history is kept exactly as Claude returned it, and declined requests are retried on a fallback model by the API.
- `backend/server.js` serves the site and `POST /api/chat` (`{ chatId, message }` in, `{ chatId, reply, handoff, verified }` out). Chats are kept in memory for 30 minutes.

## Tests

```
npm test
```

Runs the tool tests, guardrail tests and agent loop tests (the loop tests use a scripted stand-in for Claude, so they need no key).

Live tests (use your API key; about $0.05 for all 37 on Haiku, capped at $0.50 per run):

```
npm run eval                 all cases
npm run eval -- --failed     only cases that failed or didn't run last time
npm run eval -- B1 X3        just these
```

Results go to `tests/eval-report.md`.

