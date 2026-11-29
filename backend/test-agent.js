// Run: node test-agent.js
// Tests the agent loop and server with a scripted stand-in for Claude, so no API key or cost is needed.
// It checks the plumbing (tool calls, guardrails, history, HTTP), not the model's judgement; that is step 6.
const assert = require("node:assert/strict");
const { createNova } = require("./agent");
const { startServer } = require("./server");
const { resetMockData } = require("./tools");

// A fake client: each call returns the next scripted response and records what it was sent.
function fakeClient(script) {
  const calls = [];
  let n = 0;
  return {
    calls,
    beta: { messages: { create: async (params) => {
      calls.push(structuredClone(params));
      const step = script[n++];
      if (!step) throw new Error("script ran out");
      return typeof step === "function" ? step(params) : step;
    } } },
  };
}
let id = 0;
const toolUse = (name, input) => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "tu_" + ++id, name, input }] });
const say = (text) => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text }] });
const lastToolResult = (params) => JSON.parse(params.messages.at(-1).content.at(-1).content);

let passed = 0; const results = [];
async function t(name, fn) { resetMockData(); try { await fn(); passed++; results.push("PASS  " + name); } catch (e) { results.push("FAIL  " + name + "\n      " + e.message); } }

(async () => {
  await t("request shape: model, cached system prompt, tools, fallbacks, effort", async () => {
    const c = fakeClient([say("Hi! How can I help?")]);
    const nova = createNova({ client: c });
    await nova.send(nova.newChat(), "hello");
    const p = c.calls[0];
    assert.equal(p.model, "claude-opus-5-5");
    assert.equal(p.system[0].cache_control.type, "ephemeral");
    assert.equal(p.tools.length, 27);
    assert.equal(p.fallbacks, "default");
    assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
    assert.equal(p.output_config.effort, "medium");
    assert.equal(p.thinking, undefined);
  });

  await t("verification and bill lookup across turns, history kept append-only", async () => {
    const c = fakeClient([
      toolUse("start_verification", { phone_or_account: "0400 111 222" }),
      (p) => { assert.match(lastToolResult(p).code_sent_to, /1222/); return say("I've sent a code to your mobile ending 1222. What is it?"); },
      toolUse("check_verification_code", { code: "123456" }),
      toolUse("get_bill_summary", {}),
      (p) => { assert.equal(lastToolResult(p).next_bill_estimate.total, 71.67); return say("Thanks Alex. Your next bill is about $71.67, due 26 Dec."); },
    ]);
    const nova = createNova({ client: c }); const chat = nova.newChat();
    const r1 = await nova.send(chat, "my number is 0400 111 222");
    assert.match(r1.reply, /ending 1222/);
    const r2 = await nova.send(chat, "123456");
    assert.equal(r2.verified, true);
    assert.match(r2.reply, /\$71\.67/);
    // Each request starts with the previous one's messages unchanged
    for (let i = 1; i < c.calls.length; i++) assert.deepEqual(c.calls[i].messages.slice(0, c.calls[i - 1].messages.length), c.calls[i - 1].messages);
  });

  await t("guardrail stops the model from confirming a charge in the same turn", async () => {
    const c = fakeClient([
      toolUse("start_verification", { phone_or_account: "0400333444" }), say("Code please."),
      toolUse("check_verification_code", { code: "123456" }),
      toolUse("add_data_addon", { addon_id: "data10" }),
      (p) => toolUse("add_data_addon", { addon_id: "data10", confirmation_token: lastToolResult(p).confirmation_token }),
      (p) => { assert.equal(lastToolResult(p).error, "customer_has_not_confirmed"); return say("That's $10.00 for 10 GB. Shall I go ahead?"); },
    ]);
    const nova = createNova({ client: c }); const chat = nova.newChat();
    await nova.send(chat, "0400333444");
    const r = await nova.send(chat, "123456, and add 10GB");
    assert.match(r.reply, /Shall I go ahead/);
  });

  await t("charge goes through after the customer's yes in the next message", async () => {
    let token;
    const c = fakeClient([
      toolUse("start_verification", { phone_or_account: "0400333444" }), say("Code please."),
      toolUse("check_verification_code", { code: "123456" }),
      toolUse("add_data_addon", { addon_id: "data10" }),
      (p) => { token = lastToolResult(p).confirmation_token; return say("That's $10.00 for 10 GB until 6 Dec. Shall I go ahead?"); },
      () => toolUse("add_data_addon", { addon_id: "data10", confirmation_token: token }),
      (p) => { assert.equal(lastToolResult(p).status, "done"); return say("Done. Your 10 GB pack is active."); },
    ]);
    const nova = createNova({ client: c }); const chat = nova.newChat();
    await nova.send(chat, "0400333444");
    await nova.send(chat, "123456 add 10GB please");
    assert.match((await nova.send(chat, "yes please")).reply, /active/);
  });

  await t("card numbers never reach the model and the reply warns the customer", async () => {
    const c = fakeClient([say("I'll send you a secure payment link instead.")]);
    const nova = createNova({ client: c });
    const r = await nova.send(nova.newChat(), "pay with 4111 1111 1111 1111");
    assert.ok(!JSON.stringify(c.calls[0].messages).includes("4111 1111"));
    assert.match(r.reply, /don't share card details/);
  });

  await t("handoff is reported to the website", async () => {
    const c = fakeClient([toolUse("handoff_to_human", { reason: "customer_request", summary: "Wants a person." }), say("A specialist will join shortly.")]);
    const nova = createNova({ client: c });
    const r = await nova.send(nova.newChat(), "real person please");
    assert.match(r.handoff.ticket, /^HO-/);
  });

  await t("refusal and API errors give a safe reply; a failed first call can be resent", async () => {
    const c = fakeClient([{ stop_reason: "refusal", usage: {}, content: [] }, () => { throw new Error("network down"); }]);
    const nova = createNova({ client: c }); const chat = nova.newChat();
    assert.match((await nova.send(chat, "something odd")).reply, /can't help with that/);
    const before = chat.messages.length;
    const r = await nova.send(chat, "hello?");
    assert.equal(r.error, true); assert.equal(chat.messages.length, before);
  });

  await t("emergency line is added to the reply", async () => {
    const c = fakeClient([say("Let's get you connected.")]);
    const nova = createNova({ client: c });
    assert.match((await nova.send(nova.newChat(), "it's an emergency and I have no signal")).reply, /^If you or someone else is in danger/);
  });

  await t("server serves the site, health, and keeps one chat per chatId", async () => {
    const c = fakeClient([say("Hi there."), say("Still here.")]);
    const server = await startServer({ nova: createNova({ client: c }), port: 0 });
    const base = `http://localhost:${server.address().port}`;
    try {
      assert.match(await (await fetch(base + "/")).text(), /Novotel/);
      assert.equal((await (await fetch(base + "/api/health")).json()).ok, true);
      const post = (b) => fetch(base + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
      const a = await post({ message: "hi" });
      const b = await post({ chatId: a.chatId, message: "again" });
      assert.equal(b.chatId, a.chatId); assert.equal(b.reply, "Still here.");
      assert.equal(c.calls[1].messages.length, 3);
      assert.equal((await fetch(base + "/api/chat", { method: "POST", body: "nope" })).status, 400);
    } finally { server.close(); }
  });

  console.log(results.join("\n"));
  console.log(`\n${passed} of ${results.length} tests passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
