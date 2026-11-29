# Novotel support agent: Step 1 use-case scope

Novotel is a fictional mobile and home-internet provider used for this sample. Everything here uses mock data.

## Shared rules (apply to every use case)

- **Identity before account data.** Anyone can ask general questions (plans, roaming rates, outage map). Anything tied to an account (bill, usage, SIM, plan change) needs verification first: account number or phone number, plus a one-time code sent to the phone on file (mocked as `123456`).
- **Confirm before anything that costs money or changes service.** The agent states the exact change, price difference, and effective date, then waits for an explicit "yes".
- **Never invent numbers.** Amounts, usage, and outage status come only from tool results. If a tool fails, say so and offer a human.
- **Human handoff** is always available on request ("agent", "human", "representative") and is mandatory in the escalation cases listed per use case. Handoff passes a short summary so the customer does not repeat themselves.
- **Out of scope for the bot:** porting a number out, cancelling service, fraud or SIM-swap disputes, legal or regulatory complaints, payment card entry. These go straight to a human.

## Use cases

### 1. Check my bill
- **Intents:** "How much do I owe?", "When is my bill due?", "Did my payment go through?", "Send me my last bill."
- **Data needed:** current balance, due date, last payment (amount, date, status), last 3 statements.
- **Actions:** `get_bill_summary`, `list_statements`, `get_payment_status`.
- **Escalate when:** payment shows failed twice, account is past due more than 30 days or suspended, or the customer wants a payment arrangement.

### 2. Explain a charge
- **Intents:** "Why is my bill higher this month?", "What is this $15 charge?", "What's the prorated amount?"
- **Data needed:** itemised statement lines with type (plan, add-on, overage, roaming, one-time, tax, proration) and a comparison with the previous bill.
- **Actions:** `get_bill_line_items`, `compare_bills`.
- **Escalate when:** the customer disputes a charge and wants a credit (the bot may offer goodwill credit up to $10 once per 12 months; above that, human), or a charge type is unknown.

### 3. Data usage
- **Intents:** "How much data have I used?", "When does my data reset?", "Why am I being slowed down?", "Who on my plan is using the most?"
- **Data needed:** usage per line this cycle, allowance, cycle reset date, throttle status.
- **Actions:** `get_usage`, `list_data_addons`, `add_data_addon` (costly, needs confirmation).
- **Escalate when:** usage looks impossible (for example, a large spike on a line the customer says was off), which may signal fraud.

### 4. Change my plan
- **Intents:** "Upgrade me to unlimited", "Is there a cheaper plan?", "Add a line", "Remove an add-on."
- **Data needed:** current plan, eligible plans, price difference, effective date (next cycle by default), contract or device-payment constraints.
- **Actions:** `list_eligible_plans`, `quote_plan_change`, `change_plan` (needs confirmation, account holder only).
- **Escalate when:** the change triggers an early-termination or device balance fee, the speaker is an authorised user rather than the account holder, or the customer asks to cancel.

### 5. Roaming
- **Intents:** "I'm going to Spain, will my phone work?", "How much is roaming in Japan?", "Turn on a travel pass", "I was charged for roaming."
- **Data needed:** country rate zone, whether roaming is enabled on the line, travel pass options and prices.
- **Actions:** `get_roaming_rates` (public), `get_line_roaming_status`, `add_travel_pass` (needs confirmation), `set_roaming_enabled`.
- **Escalate when:** the customer is abroad with no service after basic checks, or disputes roaming charges above the goodwill limit.

### 6. Outage status
- **Intents:** "Is there an outage in my area?", "My internet is down", "When will it be fixed?"
- **Data needed:** active incidents by postcode, ETA, affected services.
- **Actions:** `check_outage(postcode)` (public), `subscribe_outage_updates`.
- **Escalate when:** no known outage but the customer has no service after troubleshooting, or the outage exceeds 24 hours (offer to log a credit request through a human).

### 7. SIM or eSIM activation
- **Intents:** "Activate my new SIM", "Set up eSIM on my new phone", "My SIM says not registered", "Transfer my number to a new phone."
- **Data needed:** SIM/ICCID status, device eSIM compatibility, line status.
- **Actions:** `get_sim_status`, `activate_sim(iccid)` (needs confirmation), `send_esim_qr` (to the verified email on file only).
- **Escalate when:** any request to move a number to a new SIM that the customer did not order (SIM-swap fraud risk), ICCID not found, or activation fails twice.

### 8. Troubleshooting
- **Intents:** "No signal", "Calls drop", "Can't send texts", "Home internet is slow", "Mobile data not working."
- **Data needed:** outage check, line status (suspended, throttled), device type, router status for home internet.
- **Actions:** `check_outage`, `get_line_status`, `run_network_reset` (mocked), guided steps from the troubleshooting knowledge base.
- **Escalate when:** the guided steps are complete and the issue persists, a technician visit is needed, or the device appears faulty.

## Summary table

| Use case | Needs verification | Costly action needing confirmation | Main escalation trigger |
|---|---|---|---|
| Check my bill | Yes | No | Suspended / payment arrangement |
| Explain a charge | Yes | Credit over $10 | Dispute above limit |
| Data usage | Yes | Data add-on | Suspected fraud |
| Change my plan | Yes (account holder) | Plan change | Fees, cancellation |
| Roaming | Rates no, account yes | Travel pass | No service abroad |
| Outage status | No | No | Outage over 24h |
| SIM / eSIM | Yes | Activation | SIM-swap risk |
| Troubleshooting | Partly | No | Steps exhausted |
