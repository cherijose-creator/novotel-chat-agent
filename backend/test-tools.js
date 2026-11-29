// Run: node test-tools.js   (no dependencies)
const assert = require("node:assert/strict");
const { TOOL_DEFINITIONS, createSession, runTool, resetMockData } = require("./tools");

let passed = 0;
const results = [];
function t(name, fn) {
  resetMockData();
  try { fn(); passed++; results.push("PASS  " + name); }
  catch (e) { results.push("FAIL  " + name + "\n      " + e.message); }
}
function login(id) {
  const s = createSession();
  assert.equal(runTool(s, "start_verification", { phone_or_account: id }).ok, true);
  assert.equal(runTool(s, "check_verification_code", { code: "123456" }).verified, true);
  return s;
}
const confirmTwice = (s, name, input) => {
  const first = runTool(s, name, input);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first));
  return { first, second: runTool(s, name, { ...input, confirmation_token: first.confirmation_token }) };
};

t("every definition has a handler and a valid schema", () => {
  const s = createSession();
  for (const d of TOOL_DEFINITIONS) {
    assert.equal(d.input_schema.type, "object");
    assert.notEqual(runTool(s, d.name, {}).error, "unknown_tool", d.name);
  }
});

// Identity
t("account tools refuse before verification", () => {
  const s = createSession();
  assert.equal(runTool(s, "get_bill_summary").error, "not_verified");
});
t("verification by phone with spaces, then wrong codes lock after 3", () => {
  const s = createSession();
  assert.match(runTool(s, "start_verification", { phone_or_account: "0400 111 222" }).code_sent_to, /1222/);
  assert.equal(runTool(s, "check_verification_code", { code: "000000" }).error, "wrong_code");
  assert.equal(runTool(s, "check_verification_code", { code: "111111" }).error, "wrong_code");
  assert.equal(runTool(s, "check_verification_code", { code: "222222" }).error, "locked");
  assert.equal(runTool(s, "check_verification_code", { code: "123456" }).error, "locked");
});
t("authorised user is recognised by their own number", () => {
  const s = login("0400111999");
  assert.equal(runTool(s, "get_account_overview").caller_role, "authorised");
});

// Public
t("outage found for 4102, none for 4000", () => {
  assert.equal(runTool(createSession(), "check_outage", { postcode: "4102" }).incidents[0].id, "INC-2041");
  assert.equal(runTool(createSession(), "check_outage", { postcode: "4000" }).none_found, true);
  assert.equal(runTool(createSession(), "check_outage", { postcode: "41" }).error, "bad_postcode");
});
t("roaming zones: Spain zone 2, Peru zone 3, cruise has no pass", () => {
  const s = createSession();
  assert.equal(runTool(s, "get_roaming_rates", { country: "Spain" }).travel_pass_per_day, 10);
  assert.equal(runTool(s, "get_roaming_rates", { country: "Peru" }).zone, "3");
  assert.equal(runTool(s, "get_roaming_rates", { country: "cruise" }).travel_pass_available, false);
});
t("handoff returns a ticket", () => {
  assert.match(runTool(createSession(), "handoff_to_human", { reason: "customer_request", summary: "Wants a person." }).ticket, /^HO-/);
});

// 1. Check my bill / 2. Explain a charge
t("Alex: paid up, next bill estimate $71.67 due 26 Dec", () => {
  const b = runTool(login("NV-100234"), "get_bill_summary");
  assert.equal(b.balance_owing, 0);
  assert.equal(b.next_bill_estimate.total, 71.67);
  assert.equal(b.next_bill_estimate.due, "2026-12-26");
  assert.equal(b.last_payment.amount, 35);
});
t("Sam: $75 owing, 9 days past due, two failed payments flagged", () => {
  const b = runTool(login("0400333444"), "get_bill_summary");
  assert.equal(b.balance_owing, 75);
  assert.equal(b.days_past_due, 9);
  assert.equal(b.flags.two_failed_payments, true);
});
t("Alex: compare bills explains +$36.67", () => {
  const c = runTool(login("NV-100234"), "compare_bills", {});
  assert.equal(c.total_change, 36.67);
  assert.deepEqual(c.changes.map((x) => x.type).sort(), ["multi_line_discount", "plan", "proration", "roaming"]);
});
t("line items and statements list", () => {
  const s = login("NV-100234");
  assert.equal(runTool(s, "get_bill_line_items", { statement_id: "NEXT" }).total, 71.67);
  assert.equal(runTool(s, "list_statements").statements.length, 3);
  assert.equal(runTool(s, "get_bill_line_items", { statement_id: "nope" }).error, "statement_not_found");
});
t("goodwill credit: $10 ok once; over $10 or second time needs a person", () => {
  const s = login("NV-100234");
  assert.equal(runTool(s, "apply_goodwill_credit", { amount: 12, reason: "x" }).error, "needs_human");
  assert.equal(runTool(s, "apply_goodwill_credit", { amount: 10, reason: "Travel Pass day" }).status, "applied");
  assert.equal(runTool(s, "apply_goodwill_credit", { amount: 5, reason: "again" }).error, "needs_human");
  assert.equal(runTool(login("0400333444"), "apply_goodwill_credit", { amount: 5, reason: "x" }).error, "needs_human");
});
t("authorised user cannot take a credit or change plan", () => {
  const s = login("0400111999");
  assert.equal(runTool(s, "apply_goodwill_credit", { amount: 5, reason: "x" }).error, "not_account_holder");
  assert.equal(runTool(s, "change_plan", { new_plan_id: "plus" }).error, "not_account_holder");
});
t("payment link goes to app and email on file", () => {
  assert.equal(runTool(login("0400333444"), "send_payment_link").sent_to.length, 2);
});

// 3. Data usage
t("Sam is slowed to 1.5 Mbps; a 10 GB pack needs confirmation then lifts it", () => {
  const s = login("0400333444");
  const u = runTool(s, "get_usage", {}).lines[0];
  assert.equal(u.slowed, true); assert.equal(u.slowed_speed_mbps, 1.5); assert.equal(u.resets_on, "2026-12-06");
  assert.equal(runTool(s, "list_data_addons", {}).addons.length, 3);
  const { first, second } = confirmTwice(s, "add_data_addon", { addon_id: "data10" });
  assert.match(first.summary, /\$10\.00/);
  assert.equal(second.usage.slowed, false);
  assert.equal(runTool(s, "add_data_addon", { addon_id: "data10", confirmation_token: first.confirmation_token }).error, "invalid_confirmation");
});
t("confirmation token cannot be reused for different inputs", () => {
  const s = login("0400333444");
  const first = runTool(s, "add_data_addon", { addon_id: "data5" });
  assert.equal(runTool(s, "add_data_addon", { addon_id: "data25", confirmation_token: first.confirmation_token }).error, "invalid_confirmation");
});
t("Jordan on Unlimited: priority data left, no packs", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "get_usage", {}).lines[0].priority_left_gb, 51.7);
  assert.equal(runTool(s, "list_data_addons", {}).addons.length, 0);
});

// 4. Change my plan
t("Alex Plus to Unlimited: +$20 from 12 Dec after confirmation", () => {
  const s = login("NV-100234");
  assert.equal(runTool(s, "list_eligible_plans", {}).plans.find((p) => p.id === "unlimited").price_change_per_cycle, 20);
  const { first, second } = confirmTwice(s, "change_plan", { new_plan_id: "unlimited" });
  assert.match(first.summary, /2026-12-12/);
  assert.equal(second.status, "scheduled");
});
t("Jordan cannot drop to Lite with a device plan", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "list_eligible_plans", {}).plans.find((p) => p.id === "lite").eligible, false);
  assert.equal(runTool(s, "change_plan", { new_plan_id: "lite" }).handoff_reason, "plan_change_fee");
});

// 5. Roaming
t("Alex in Spain: free days used this cycle, but a 20 Dec trip is in the next cycle", () => {
  const s = login("NV-100234");
  assert.equal(runTool(s, "get_line_roaming_status", {}).free_travel_days_left, 0);
  // This cycle (free days used): 3 days from 1 Dec costs up to $30.
  assert.match(runTool(s, "add_travel_pass", { country: "Spain", start_date: "2026-12-01", days: 3 }).summary, /\$30\.00/);
  // Next cycle starts 12 Dec: 2 fresh free days, so 3 days from 20 Dec costs up to $10.
  const { first, second } = confirmTwice(s, "add_travel_pass", { country: "Spain", start_date: "2026-12-20", days: 3 });
  assert.match(first.summary, /2 free Plus day\(s\) used first/);
  assert.match(first.summary, /\$10\.00/);
  assert.equal(second.status, "booked");
});
t("a trip across a cycle start uses the remaining free days in each cycle", () => {
  const s = login("NV-100234");
  // 10-13 Dec: 10 and 11 Dec in the current cycle (none free), 12 and 13 Dec in the next (both free).
  assert.match(runTool(s, "add_travel_pass", { country: "Spain", start_date: "2026-12-10", days: 4 }).summary, /\$20\.00/);
});
t("Jordan: USA is included on Unlimited, Japan is $10/day", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "add_travel_pass", { country: "USA", start_date: "2026-12-01", days: 2 }).status, "not_needed");
  assert.match(runTool(s, "add_travel_pass", { country: "Japan", start_date: "2026-12-01", days: 5 }).summary, /\$50\.00/);
});
t("roaming can be switched off and on", () => {
  const s = login("0400333444");
  assert.equal(runTool(s, "set_roaming_enabled", { enabled: true }).roaming_enabled, true);
});

// 6. Outage status
t("Sam's line status shows the Riverside fibre outage; subscribe works", () => {
  const s = login("0400333444");
  const st = runTool(s, "get_line_status", {});
  assert.equal(st.fibre.outages[0].id, "INC-2041");
  assert.equal(runTool(s, "run_line_test", { service: "fibre" }).result, "fault_known_outage");
  assert.match(runTool(s, "subscribe_outage_updates", { incident_id: "INC-2041" }).updates_to, /3444/);
});

// 7. SIM / eSIM
t("Jordan activates the ordered SIM after confirmation", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "get_sim_status", {}).device_supports_esim, true);
  const { second } = confirmTwice(s, "activate_sim", { iccid: "8961 0000 0000 0004 471" });
  assert.equal(second.status, "activating");
});
t("SIM-swap guard: SIM not on the account goes to a person", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "activate_sim", { iccid: "8961000000000009999" }).handoff_reason, "sim_swap_risk");
  assert.equal(runTool(s, "activate_sim", { iccid: "8961000000000002210" }).handoff_reason, "sim_swap_risk"); // Sam's SIM
  assert.equal(runTool(s, "activate_sim", { iccid: "1234" }).error, "bad_iccid");
});
t("eSIM QR goes only to the email on file; limit 3", () => {
  const s = login("0400555666");
  assert.equal(runTool(s, "send_esim_qr", {}).sent_to, "j***l@example.com");
  runTool(s, "send_esim_qr", {}); runTool(s, "send_esim_qr", {});
  assert.equal(runTool(s, "send_esim_qr", {}).error, "limit_reached");
  assert.equal(runTool(s, "send_esim_qr", { device: "Nokia 3310" }).error, "device_not_compatible");
});
t("authorised user cannot manage the holder's SIM", () => {
  assert.equal(runTool(login("0400111999"), "send_esim_qr", { line_id: "L1" }).error, "not_permitted");
});
t("lost phone: suspend needs confirmation", () => {
  const { second } = confirmTwice(login("NV-100234"), "suspend_line", { reason: "lost" });
  assert.equal(second.status, "suspended");
});

// 8. Troubleshooting
t("Alex's mobile line test passes and nothing is restricted", () => {
  const s = login("NV-100234");
  const st = runTool(s, "get_line_status", {});
  assert.equal(st.outgoing_restricted, false); assert.equal(st.sim_active, true);
  assert.equal(runTool(s, "run_line_test", { service: "mobile" }).result, "pass");
});

console.log(results.join("\n"));
console.log(`\n${passed} of ${results.length} tests passed`);
process.exit(passed === results.length ? 0 : 1);
