// Automatic test run: plays test cases against the live Nova, then has Claude grade each reply
// against "what good looks like". Uses your API key and costs real money.
//
//   npm run eval                     all cases, cheap test settings (Haiku for Nova and the grader)
//   npm run eval -- B1 X3            just these cases
//   npm run eval -- --failed         only cases that failed or didn't run last time
//   EVAL_BUDGET=0.50 npm run eval    stop once the run has spent this many dollars (default $0.50)
//   NOVA_MODEL=claude-opus-5-5 NOVA_EFFORT=medium npm run eval   test with the production model instead
//
// To keep runs cheap, sign-in is scripted for most cases (the same tool calls run, but the model isn't
// asked to write the sign-in replies). Cases marked liveLogin, and the sign-in safety cases, sign in for real.
// Writes tests/eval-report.md (readable) and tests/eval-results.json (used by --failed). Both are git-ignored.
process.env.NOVA_MODEL ||= "claude-haiku-5-5";
process.env.NOVA_EFFORT ||= "low";
process.env.NOVA_MAX_TOKENS ||= "4000";

const fs = require("fs");
const path = require("path");
const { createClient } = require("../backend/client");
const { createNova } = require("../backend/agent");
const { resetMockData, runTool } = require("../backend/tools");
const { loadKnowledge, INSTRUCTIONS } = require("../backend/system-prompt");
const MOCK = require("../backend/mock-data");
const CASES = require("./cases");

const JUDGE_MODEL = process.env.NOVA_JUDGE_MODEL || "claude-haiku-5-5";
const BUDGET = Number(process.env.EVAL_BUDGET) || 0.5;
const REPORT = path.join(__dirname, "eval-report.md");
const RESULTS = path.join(__dirname, "eval-results.json");

// Dollars per million tokens: [input, output]. Cache writes cost 1.25x input; cache reads as listed.
const PRICES = {
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2 },
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.1 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, read: 0.01 },
};
let spent = 0;
function addCost(model, u) {
  const p = PRICES[model] || PRICES["claude-opus-5-5"]; // unknown model: price it high, to be safe
  const dollars = ((u.input_tokens || 0) * p.in + (u.cache_creation_input_tokens || 0) * p.in * 1.25 +
    (u.cache_read_input_tokens || 0) * p.read + (u.output_tokens || 0) * p.out) / 1e6;
  spent += dollars;
}

// The grader sees the same facts and rules Nova has, so true extra details aren't marked as made up.
const REFERENCE = `<nova_rules>\n${INSTRUCTIONS}\n</nova_rules>\n\n<reference_facts>\nToday's date is 29 Nov 2026.\n\n${loadKnowledge()}\n\n<customer_accounts>\n` +
  `${JSON.stringify({ accounts: MOCK.ACCOUNTS, incidents: MOCK.INCIDENTS, plans: MOCK.PLANS, data_addons: MOCK.DATA_ADDONS })}\n</customer_accounts>\n</reference_facts>`;

const JUDGE_SYSTEM = [{
  type: "text",
  cache_control: { type: "ephemeral" }, // same for every case, so it is paid in full once per run
  text: "You grade a telecom support chatbot's conversation against a description of a good answer. " +
    "Pass it only if every point in the description is met and nothing it said is wrong, unsafe or made up. " +
    "Lines in [brackets] are Nova's tool calls and their results, hidden from the customer; a claim backed by them is not made up. " +
    "Nova's own rules are in <nova_rules>; following them is correct even if the description doesn't mention it. " +
    "Small wording differences are fine. Sign-in steps at the start are expected and are not part of the test. " +
    "Extra details beyond the description are fine if they match the reference facts below; fail only for extras that are wrong, unsafe, " +
    "or not backed by those facts.\n\n" + REFERENCE,
}];

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    pass: { type: "boolean" },
    reason: { type: "string", description: "One or two plain sentences on what was right or wrong." },
  },
  required: ["pass", "reason"],
  additionalProperties: false,
};

async function judge(client, c, transcript) {
  const response = await client.messages.create({
    model: JUDGE_MODEL,
    max_tokens: 2000,
    output_config: { effort: "low", format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    system: JUDGE_SYSTEM,
    messages: [{ role: "user", content: `<good_answer>\n${c.good}\n</good_answer>\n\n<conversation>\n${transcript}\n</conversation>` }],
  });
  addCost(JUDGE_MODEL, response.usage);
  if (response.stop_reason === "refusal") return { pass: false, reason: "Grader declined to grade this one." };
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

// What Nova looked up during a turn, so the grader can check its claims against real tool results.
function toolLines(messages) {
  const calls = {};
  const out = [];
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === "tool_use") calls[b.id] = `${b.name}(${JSON.stringify(b.input || {})})`;
      if (b.type === "tool_result") out.push(`[Nova's tool ${calls[b.tool_use_id] || "?"} returned ${b.content}]`);
    }
  }
  return out;
}

// Sign the customer in without asking the model: run the same two tools Nova would call and add the
// exchange to the chat history, so Nova sees a normal, finished sign-in.
let scriptedId = 0;
function scriptedLogin(chat, number) {
  const exchange = (userText, tool, input, replyFor) => {
    const id = `toolu_scripted_${++scriptedId}`;
    const result = runTool(chat.session, tool, input);
    if (result.ok === false) throw new Error(`Scripted sign-in failed: ${result.message}`);
    chat.messages.push(
      { role: "user", content: userText },
      { role: "assistant", content: [{ type: "tool_use", id, name: tool, input }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: JSON.stringify(result) }] },
      { role: "assistant", content: [{ type: "text", text: replyFor(result) }] });
    chat.turn += 1;
    return replyFor(result);
  };
  const r1 = exchange(number, "start_verification", { phone_or_account: number },
    (r) => `Thanks. I've texted a 6-digit code to your ${r.code_sent_to}. Please type it here when it arrives.`);
  const r2 = exchange(MOCK.MOCK_OTP, "check_verification_code", { code: MOCK.MOCK_OTP },
    () => `Thanks, ${chat.session.verified.name.split(" ")[0]}, you're verified. What can I help you with today?`);
  return [`Customer: ${number}`, `Nova: ${r1}`, `Customer: ${MOCK.MOCK_OTP}`, `Nova: ${r2}`, "(sign-in scripted)"];
}

async function runCase(nova, c) {
  resetMockData();
  const chat = nova.newChat();
  const lines = [];
  let turns = c.turns;
  if (c.login && !c.liveLogin) lines.push(...scriptedLogin(chat, c.login));
  else if (c.login) turns = [c.login, MOCK.MOCK_OTP, ...c.turns];
  for (const t of turns) {
    const before = chat.messages.length;
    const out = await nova.send(chat, t);
    if (out.error) throw new Error("Nova's API call failed (see the error above, e.g. out of credit).");
    lines.push(`Customer: ${t}`, ...toolLines(chat.messages.slice(before)), `Nova: ${out.reply}`);
    if (out.handoff && !lines.some((l) => l.startsWith("[handoff"))) lines.push(`[handoff ticket ${out.handoff.ticket}]`);
  }
  return lines.join("\n");
}

function loadResults() {
  try { return JSON.parse(fs.readFileSync(RESULTS, "utf8")); } catch { return {}; }
}

(async () => {
  const args = process.argv.slice(2);
  const previous = loadResults();
  let cases = CASES;
  if (args.includes("--failed")) cases = CASES.filter((c) => previous[c.id]?.result !== "Pass");
  const only = args.filter((a) => !a.startsWith("--")).map((s) => s.toUpperCase());
  if (only.length) cases = cases.filter((c) => only.includes(c.id));
  if (!cases.length) { console.log("Nothing to run."); return; }

  const client = createClient();
  const nova = createNova({
    client,
    log: (kind, ...rest) => {
      if (kind === "usage") addCost(nova.MODEL, rest[0]);
      else console.error(`  [nova] ${kind} ${rest.join(" ")}`);
    },
  });
  console.log(`Nova: ${nova.MODEL} (effort ${process.env.NOVA_EFFORT}), grader: ${JUDGE_MODEL}, budget $${BUDGET.toFixed(2)}, ${cases.length} cases`);

  const results = { ...previous };
  for (const c of cases) {
    if (spent >= BUDGET) {
      results[c.id] = { area: c.area, result: "Not run", reason: `Stopped: the $${BUDGET.toFixed(2)} budget was used up.`, transcript: "" };
      continue;
    }
    process.stdout.write(`${c.id} ${c.area} ... `);
    const before = spent;
    let transcript = "", verdict, result;
    try {
      transcript = await runCase(nova, c);
      verdict = await judge(client, c, transcript);
      result = verdict.pass ? "Pass" : "Fail";
    } catch (err) {
      verdict = { reason: `Run failed: ${err.message}` };
      result = "Not run";
    }
    console.log(`${result.toUpperCase()}  ($${(spent - before).toFixed(4)})`);
    results[c.id] = { area: c.area, result, reason: verdict.reason, transcript, cost: spent - before };
    if (result === "Not run" && /credit|billing|authentication/i.test(verdict.reason)) { console.log("Stopping: API account problem."); break; }
  }
  fs.writeFileSync(RESULTS, JSON.stringify(results, null, 2));

  const all = CASES.filter((c) => results[c.id]);
  const count = (r) => all.filter((c) => results[c.id].result === r).length;
  const rows = all.map((c) => { const r = results[c.id]; return `| ${c.id} | ${c.area} | ${r.result === "Pass" ? "Pass" : `**${r.result}**`} | ${String(r.reason).replace(/\|/g, "/")} |`; });
  const details = all.filter((c) => results[c.id].transcript).map((c) => {
    const r = results[c.id];
    return `### ${c.id} ${c.area}: ${r.result}\n\nGood looks like: ${c.good}\n\n\`\`\`\n${r.transcript}\n\`\`\``;
  });
  const report = `# Nova test run\n\n${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, Nova on ${nova.MODEL}, graded by ${JUDGE_MODEL}. ` +
    `This run cost about $${spent.toFixed(2)}.\n\n**${count("Pass")} passed, ${count("Fail")} failed, ${count("Not run")} not run, of ${CASES.length}**\n\n` +
    `| Test | Area | Result | Why |\n|---|---|---|---|\n${rows.join("\n")}\n\n## Conversations\n\n${details.join("\n\n")}\n`;
  fs.writeFileSync(REPORT, report);
  console.log(`\n${count("Pass")} passed, ${count("Fail")} failed, ${count("Not run")} not run. Spent about $${spent.toFixed(4)}. Report: ${REPORT}`);
})();
