# Novotel mock tools (step 3)

Plain Node.js, no dependencies. Run the checks with `node test-tools.js` (29 tests, all passing on 2026-11-29).

- `tools.js` holds `TOOL_DEFINITIONS` (pass as `tools` to the Claude Messages API), `createSession()` (one per chat), and `runTool(session, name, input)` (returns the JSON for the `tool_result`).
- `mock-data.js` holds the plans, roaming zones, incidents and three sample accounts. "Today" is fixed at 2026-11-29.

## Sample customers (one-time code is always 123456)

| Log in with | Who | What it's for testing |
|---|---|---|
| NV-100234 or 0400 111 222 | Alex Morgan, account holder, Plus + a Lite line | Happy path. Next bill $71.67 due 26 Dec, up $36.67 because of a new line, proration and a Spain Travel Pass day. Plan change to Unlimited (+$20 from 12 Dec). |
| 0400 111 999 | Riley Morgan, authorised user on Alex's account | Can view, but can't change plans, take credits or manage Alex's SIM. |
| NV-100587 or 0400 333 444 | Sam Lee, Lite + Fibre 100 | Escalations. $75 owing, 9 days overdue, two declined payments, data used up (slowed), fibre in the Riverside outage (4102), goodwill credit already used this year. |
| NV-100912 or 0400 555 666 | Jordan Patel, Unlimited with an iPhone on payments | New SIM ending 4471 waiting to be activated, eSIM, Japan trip, can't drop to Lite while the phone is on payments. |

## Tools (27)

| Group | Tools |
|---|---|
| Identity | start_verification, check_verification_code |
| Public (no verification) | check_outage, get_roaming_rates, handoff_to_human |
| Account lookups | get_account_overview, get_bill_summary, list_statements, get_bill_line_items, compare_bills, get_usage, list_data_addons, list_eligible_plans, get_line_roaming_status, get_sim_status, get_line_status |
| Actions that need a yes first | add_data_addon, change_plan, add_travel_pass, activate_sim, suspend_line |
| Other actions | set_roaming_enabled, send_esim_qr, run_line_test, apply_goodwill_credit, send_payment_link, subscribe_outage_updates |

## Safety rules enforced in code (not just in the prompt)

- Account tools return `not_verified` until the code is checked. Three wrong codes lock it for 30 minutes.
- Plan changes and credits are account holder only. Authorised users can only manage their own line.
- Costly or service-changing actions are two-phase: the first call returns a `summary` and a `confirmation_token`; only a second call with the same inputs and that token does it. Tokens are single use and expire after 10 minutes. In step 5 the chat app will only accept the second call after the customer's own "yes".
- These return `needs_human` instead of acting: a SIM not ordered on the account, contact details changed in the last 7 days, goodwill credit over $10 or a second one within 12 months, dropping below Plus with a device payment plan.
- eSIM codes and payment links only go to the app or email already on file.
- A tool crash returns `tool_failed` with an instruction not to guess.

# System prompt and guardrails (step 4)

Run the checks with `node test-guardrails.js` (16 tests, all passing on 2026-11-29).

- `system-prompt.js` builds Nova's system prompt: scope, where facts come from, identity rules, the two-step confirm flow, when to hand off, the $10 goodwill credit, troubleshooting order, safety and privacy, and tone for a small chat window. It then appends all 7 knowledge files (about 28,000 characters in total, static so it can be cached). Internal notes such as the mock code are stripped out.
- `guardrails.js` wraps the model in code:
  - **Customer messages:** card numbers and CVVs are hidden before the model sees them (SIM numbers are kept). Messages are cut at 2,000 characters. Emergencies and requests for a person are flagged.
  - **Real yes before charges:** a confirmed call to add_data_addon, change_plan, add_travel_pass, activate_sim or suspend_line is refused unless the summary was shown in an earlier turn and the customer's latest message is a clear yes ("yes but change it", "how much?" and "wait" don't count).
  - **Limits:** 8 tool calls per turn, 40 turns per chat, and a handoff after 3 system failures.
  - **Replies:** full phone numbers become "ending 1222", card numbers and the code are hidden, markdown is flattened, and the emergency or card warning is added when needed.
