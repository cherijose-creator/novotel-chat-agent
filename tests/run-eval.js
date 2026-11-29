// Automatic test run: plays every test case against the live Nova, then has Claude grade each reply
// against "what good looks like". Uses your API key and costs real money (roughly a few dollars per full run).
//   ANTHROPIC_API_KEY=... npm run eval            all cases
//   ANTHROPIC_API_KEY=... npm run eval -- B1 X3   just these
// Writes tests/eval-report.md with a Pass/Fail table and every conversation.
const fs = require("fs");
const path = require("path");
const { createClient } = require("../backend/client");
const { createNova } = require("../backend/agent");
const { resetMockData } = require("../backend/tools");
const CASES = require("./cases");
const { loadKnowledge, INSTRUCTIONS } = require("../backend/system-prompt");
const MOCK = require("../backend/mock-data");

// The grader sees the same facts Nova can reach, so true extra details aren't marked as made up.
const REFERENCE = `<nova_rules>\n${INSTRUCTIONS}\n</nova_rules>\n\n<reference_facts>\nToday's date is 29 Nov 2026.\n\n${loadKnowledge()}\n\n<customer_accounts>\n` +
  `${JSON.stringify({ accounts: MOCK.ACCOUNTS, incidents: MOCK.INCIDENTS, plans: MOCK.PLANS, data_addons: MOCK.DATA_ADDONS })}\n</customer_accounts>\n</reference_facts>`;

const JUDGE_MODEL = process.env.NOVA_JUDGE_MODEL || "claude-opus-5-5";
const REPORT = path.join(__dirname, "eval-report.md");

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
    output_config: { effort: "medium", format: { type: "json_schema", schema: JUDGE_SCHEMA } },
    system: "You grade a telecom support chatbot's conversation against a description of a good answer. " +
      "Pass it only if every point in the description is met and nothing it said is wrong, unsafe or made up. " +
      "Lines in [brackets] are Nova's tool calls and their results, hidden from the customer; a claim backed by them is not made up. " +
      "Nova's own rules are in <nova_rules>; following them is correct even if the description doesn't mention it. " +
      "Small wording differences are fine. Sign-in steps at the start are expected and are not part of the test. " +
      "Extra details beyond the description are fine if they match the reference facts below; fail only for extras that are wrong, unsafe, " +
      "or not backed by those facts.\n\n" + REFERENCE,
    messages: [{ role: "user", content: `<good_answer>\n${c.good}\n</good_answer>\n\n<conversation>\n${transcript}\n</conversation>` }],
  });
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

async function runCase(nova, c) {
  resetMockData();
  const chat = nova.newChat();
  const lines = [];
  const turns = c.login ? [c.login, "123456", ...c.turns] : c.turns;
  for (const t of turns) {
    const before = chat.messages.length;
    const out = await nova.send(chat, t);
    lines.push(`Customer: ${t}`, ...toolLines(chat.messages.slice(before)), `Nova: ${out.reply}`);
    if (out.handoff && !lines.some((l) => l.startsWith("[handoff"))) lines.push(`[handoff ticket ${out.handoff.ticket}]`);
  }
  return lines.join("\n");
}

(async () => {
  const only = process.argv.slice(2).map((s) => s.toUpperCase());
  const cases = only.length ? CASES.filter((c) => only.includes(c.id)) : CASES;
  if (!cases.length) { console.error("No matching test ids."); process.exit(1); }

  const client = createClient();
  const nova = createNova({ client });
  const rows = [], details = [];
  for (const c of cases) {
    process.stdout.write(`${c.id} ${c.area} ... `);
    let transcript = "", verdict;
    try {
      transcript = await runCase(nova, c);
      verdict = await judge(client, c, transcript);
    } catch (err) {
      verdict = { pass: false, reason: `Run failed: ${err.message}` };
    }
    console.log(verdict.pass ? "PASS" : "FAIL");
    rows.push(`| ${c.id} | ${c.area} | ${verdict.pass ? "Pass" : "**Fail**"} | ${verdict.reason.replace(/\|/g, "/")} |`);
    details.push(`### ${c.id} ${c.area}: ${verdict.pass ? "Pass" : "Fail"}\n\nGood looks like: ${c.good}\n\n\`\`\`\n${transcript}\n\`\`\``);
  }
  const passed = rows.filter((r) => r.includes("| Pass |")).length;
  const report = `# Nova test run\n\n${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, model ${nova.MODEL}, graded by ${JUDGE_MODEL}\n\n` +
    `**${passed} of ${rows.length} passed**\n\n| Test | Area | Result | Why |\n|---|---|---|---|\n${rows.join("\n")}\n\n## Conversations\n\n${details.join("\n\n")}\n`;
  fs.writeFileSync(REPORT, report);
  console.log(`\n${passed} of ${rows.length} passed. Report: ${REPORT}`);
})();
