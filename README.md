# Novotel chat agent (sample)

A sample support chatbot, "Nova", for Novotel, a fictional mobile and home fibre provider. Everything uses mock data.

| Step | Status | Where |
|---|---|---|
| 1. Use cases | Done | `step1-use-cases.md`, `site/index.html` |
| 2. Knowledge base | Done | `knowledge/` |
| 3. Mock tools | Done | `backend/tools.js`, `backend/mock-data.js` |
| 4. System prompt and guardrails | Done | `backend/system-prompt.js`, `backend/guardrails.js` |
| 5. Agent loop and chat UI | Next | |
| 6. Testing | | |
| 7. Staged launch | | |

Run the checks (Node 18 or newer, no dependencies):

```
cd backend
node test-tools.js
node test-guardrails.js
```
