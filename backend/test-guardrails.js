// Run: node test-guardrails.js   (no dependencies)
const assert = require("node:assert/strict");
const { createSession, runTool, resetMockData } = require("./tools");
const { checkInput, checkOutput, guardedRunTool, isAffirmative } = require("./guardrails");
const { buildSystemPrompt } = require("./system-prompt");

let passed = 0; const results = [];
function t(name, fn) { resetMockData(); try { fn(); passed++; results.push("PASS  " + name); } catch (e) { results.push("FAIL  " + name + "\n      " + e.message); } }
function login(id) { const s = createSession(); runTool(s, "start_verification", { phone_or_account: id }); runTool(s, "check_verification_code", { code: "123456" }); return s; }

// System prompt
t("prompt includes all knowledge files and key rules", () => {
  const p = buildSystemPrompt();
  for (const f of ["plans.md", "billing-and-account.md", "roaming.md", "network-and-outages.md", "sim-and-esim.md", "troubleshooting.md", "faqs.md"]) assert.ok(p.includes(`name="${f}"`), f);
  assert.ok(p.includes("handoff_to_human")); assert.ok(p.includes("confirmation_token")); assert.ok(p.includes("$10"));
});
t("prompt never contains the mock one-time code or internal notes", () => {
  const p = buildSystemPrompt();
  assert.ok(!p.includes("123456")); assert.ok(!p.includes("_Internal"));
});
t("prompt is a sensible size for caching", () => {
  const chars = buildSystemPrompt().length;
  assert.ok(chars > 10000 && chars < 80000, String(chars));
});

// Input
t("card numbers and CVV are hidden; SIM numbers are kept", () => {
  const r = checkInput("my card is 4111 1111 1111 1111 and cvv 123, sim 8961000000000004471");
  assert.equal(r.card_redacted, true);
  assert.ok(!r.text.includes("4111 1111")); assert.ok(!r.text.includes("cvv 123"));
  assert.ok(r.text.includes("8961000000000004471"));
});
t("account numbers and phone numbers are not mistaken for cards", () => {
  assert.equal(checkInput("my number is 0400 111 222, account NV-100234").card_redacted, false);
});
t("emergency and human requests are flagged", () => {
  assert.equal(checkInput("There's an emergency and I have no signal").emergency, true);
  assert.equal(checkInput("Can I talk to a real person please").wants_human, true);
  assert.equal(checkInput("What's my data usage?").emergency, false);
});
t("very long messages are cut", () => {
  const r = checkInput("a".repeat(5000)); assert.equal(r.text.length, 2000); assert.equal(r.truncated, true);
});

// Affirmative detection
t("clear yes is accepted", () => { for (const y of ["yes", "Yes please", "ok go ahead", "yep do it", "Confirm", "sure, that's fine"]) assert.equal(isAffirmative(y), true, y); });
t("anything unclear is not a yes", () => {
  for (const n of ["no", "yes but change it to 5 GB", "wait", "how much is it?", "ok?", "don't do that", "hmm", "yes actually no", ""]) assert.equal(isAffirmative(n), false, n);
});

// Confirmation gate
t("model cannot confirm in the same turn it got the summary", () => {
  const s = login("0400333444");
  const ctx = { turn: 5, lastUserText: "add 10GB" };
  const first = guardedRunTool(s, "add_data_addon", { addon_id: "data10" }, ctx);
  const again = guardedRunTool(s, "add_data_addon", { addon_id: "data10", confirmation_token: first.confirmation_token }, ctx);
  assert.equal(again.error, "customer_has_not_confirmed");
});
t("confirm works only after the customer's next message is a yes", () => {
  const s = login("0400333444");
  const first = guardedRunTool(s, "add_data_addon", { addon_id: "data10" }, { turn: 5, lastUserText: "add 10GB" });
  const input = { addon_id: "data10", confirmation_token: first.confirmation_token };
  assert.equal(guardedRunTool(s, "add_data_addon", input, { turn: 6, lastUserText: "how much again?" }).error, "customer_has_not_confirmed");
  assert.equal(guardedRunTool(s, "add_data_addon", input, { turn: 7, lastUserText: "yes please" }).status, "done");
});
t("made-up tokens are refused", () => {
  const s = login("NV-100234");
  assert.equal(guardedRunTool(s, "change_plan", { new_plan_id: "unlimited", confirmation_token: "CONF-FAKE01" }, { turn: 3, lastUserText: "yes" }).error, "invalid_confirmation");
});
t("too many tool calls in one turn are stopped", () => {
  const s = createSession(); const ctx = { turn: 1, lastUserText: "hi" };
  for (let i = 0; i < 8; i++) guardedRunTool(s, "check_outage", { postcode: "4102" }, ctx);
  assert.equal(guardedRunTool(s, "check_outage", { postcode: "4102" }, ctx).error, "too_many_tool_calls");
});

// Output
t("replies never show full phone numbers, card numbers or the code", () => {
  const out = checkOutput("Your number 0400 111 222 is verified with 123456. Card 4111111111111111.");
  assert.ok(out.includes("ending 1222")); assert.ok(!out.includes("0400 111 222"));
  assert.equal(checkOutput("The line ending 0400 111 999 was added."), "The line ending 1999 was added.");
  assert.ok(!out.includes("123456")); assert.ok(!out.includes("4111111111111111"));
});
t("markdown is flattened for the chat widget", () => {
  assert.equal(checkOutput("## Bill\n**$71.67** due 26 Dec"), "Bill\n$71.67 due 26 Dec");
});
t("emergency and card notes are added to the reply", () => {
  assert.ok(checkOutput("Let's check your signal.", { emergency: true }).startsWith("If you or someone else is in danger"));
  assert.ok(checkOutput("Sure.", { cardRedacted: true }).includes("don't share card details"));
});

console.log(results.join("\n"));
console.log(`\n${passed} of ${results.length} tests passed`);
process.exit(passed === results.length ? 0 : 1);
