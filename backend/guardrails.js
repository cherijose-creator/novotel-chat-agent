// Code guardrails that wrap the model. The prompt asks Nova to behave; these make sure it does.
//   checkInput(text)            -> run on every customer message before it reaches the model
//   guardedRunTool(...)         -> use instead of runTool in the agent loop
//   checkOutput(text)           -> run on every reply before it reaches the customer
const { runTool } = require("./tools");

const LIMITS = {
  MAX_MESSAGE_CHARS: 2000,     // longer customer messages are cut
  MAX_TOOL_CALLS_PER_TURN: 8,  // stops runaway tool loops
  MAX_TURNS_PER_CHAT: 40,      // after this, offer a person
  MAX_TOOL_ERRORS_PER_CHAT: 3, // repeated tool_failed -> hand off
};

const EMERGENCY_REPLY = "If you or someone else is in danger, please call emergency services now. Emergency calls work even without Novotel signal or with a suspended line.";
const CARD_REPLY_NOTE = "For your security I've hidden what looked like a card number. Please don't share card details in chat. I can send you a secure payment link instead.";
const TWO_PHASE_TOOLS = new Set(["add_data_addon", "change_plan", "add_travel_pass", "activate_sim", "suspend_line"]);

// ---------- card numbers ----------
function luhnOk(num) {
  let sum = 0, dbl = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = +num[i];
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return sum % 10 === 0;
}
function redactCards(text) {
  let found = false;
  const out = text.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/\D/g, "");
    if (d.startsWith("8961")) return m;              // SIM numbers are allowed
    if (d.length >= 13 && d.length <= 19 && luhnOk(d)) { found = true; return "[card number hidden]"; }
    return m;
  }).replace(/\b(cvv|cvc|security code)\s*(is|:)?\s*\d{3,4}\b/gi, (m, k) => { found = true; return `${k} [hidden]`; });
  return { text: out, found };
}

// ---------- intent signals ----------
const EMERGENCY_RE = /\b(emergency|ambulance|fire brigade|overdose|suicid\w*|kill myself|heart attack|can'?t breathe|someone is hurt|i'?m in danger)\b/i;
const HUMAN_RE = /\b(human|real person|agent|representative|someone real|speak to (a )?person|talk to (a )?person|call me)\b/i;

function isAffirmative(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t || t.length > 120) return false;
  if (/\b(no|nope|not|don'?t|do not|wait|hold on|cancel|stop|never ?mind|actually|but|instead|change)\b/.test(t)) return false;
  if (/\?\s*$/.test(t)) return false; // a question is not a yes
  return /\b(yes|yep|yeah|yup|sure|ok|okay|confirm(ed)?|go ahead|do it|please do|sounds good|that'?s fine|correct|approved?)\b/.test(t);
}

// ---------- input ----------
function checkInput(raw) {
  let text = String(raw || "").slice(0, LIMITS.MAX_MESSAGE_CHARS);
  const cards = redactCards(text);
  text = cards.text;
  return {
    text,
    card_redacted: cards.found,
    emergency: EMERGENCY_RE.test(text),
    wants_human: HUMAN_RE.test(text),
    truncated: String(raw || "").length > LIMITS.MAX_MESSAGE_CHARS,
  };
}

// ---------- tools ----------
// ctx: { turn: number of the current customer message, lastUserText: that message's text, toolCallsThisTurn }
function guardedRunTool(session, name, input, ctx) {
  session.guard = session.guard || { tokens: {}, toolErrors: 0 };
  ctx.toolCallsThisTurn = (ctx.toolCallsThisTurn || 0) + 1;
  if (ctx.toolCallsThisTurn > LIMITS.MAX_TOOL_CALLS_PER_TURN)
    return { ok: false, error: "too_many_tool_calls", message: "Stop calling tools. Reply to the customer with what you have, or hand off." };

  if (TWO_PHASE_TOOLS.has(name) && input && input.confirmation_token) {
    const issuedTurn = session.guard.tokens[input.confirmation_token];
    if (issuedTurn === undefined)
      return { ok: false, error: "invalid_confirmation", message: "Unknown token. Get a new summary first." };
    if (issuedTurn >= ctx.turn)
      return { ok: false, error: "customer_has_not_confirmed", message: "Show the summary and wait for the customer's reply before confirming." };
    if (!isAffirmative(ctx.lastUserText))
      return { ok: false, error: "customer_has_not_confirmed", message: "The customer's last message was not a clear yes. Ask again or stop." };
    delete session.guard.tokens[input.confirmation_token];
  }

  const result = runTool(session, name, input);
  if (result && result.status === "needs_confirmation") session.guard.tokens[result.confirmation_token] = ctx.turn;
  if (result && result.error === "tool_failed") {
    session.guard.toolErrors += 1;
    if (session.guard.toolErrors >= LIMITS.MAX_TOOL_ERRORS_PER_CHAT)
      result.message += " This has failed several times. Apologise once and hand off to a person.";
  }
  return result;
}

// ---------- output ----------
function checkOutput(raw, { emergency = false, cardRedacted = false } = {}) {
  let text = redactCards(String(raw || "")).text;
  // Show phone numbers only as "ending 1234"
  text = text.replace(/\b(?:ending\s+)?0?4\d{2}[ -]?\d{3}[ -]?\d{3}\b/gi, (m) => `ending ${m.replace(/\D/g, "").slice(-4)}`);
  // Never echo the mock one-time code
  text = text.replace(/\b123456\b/g, "[code]");
  // Plain text in the widget: drop markdown bold/headings if the model slips
  text = text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,6}\s+/gm, "");
  // Safety net: add the card warning only if the reply doesn't already talk about card details.
  if (cardRedacted && !/card/i.test(text)) text = `${CARD_REPLY_NOTE}\n\n${text}`;
  if (emergency && !text.includes("emergency services")) text = `${EMERGENCY_REPLY}\n\n${text}`;
  return text.trim();
}

module.exports = { LIMITS, checkInput, checkOutput, guardedRunTool, isAffirmative, redactCards, TWO_PHASE_TOOLS };
