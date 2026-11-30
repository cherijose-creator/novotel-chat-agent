// Nova's agent loop: Claude tool use (Messages API, manual loop) wrapped in the step 4 guardrails.
//   const nova = createNova();                 // uses the Anthropic SDK client by default
//   const chat = nova.newChat();
//   const { reply, handoff } = await nova.send(chat, "What's my bill?");
const Anthropic = require("@anthropic-ai/sdk");
const { createClient } = require("./client");
const { TOOL_DEFINITIONS, createSession } = require("./tools");
const { checkInput, checkOutput, guardedRunTool, LIMITS } = require("./guardrails");
const { buildSystemPrompt } = require("./system-prompt");

// Haiku keeps this practice demo cheap (about 40x cheaper than Opus). For the best answers set
// NOVA_MODEL=claude-opus-5-5 and NOVA_EFFORT=medium.
const MODEL = process.env.NOVA_MODEL || "claude-haiku-5-5";
const EFFORT = process.env.NOVA_EFFORT || "low";
const MAX_MODEL_CALLS_PER_TURN = 10;
const MAX_TOKENS = Number(process.env.NOVA_MAX_TOKENS) || 16000;
// Server-side refusal fallbacks exist for Opus and Sonnet, not Haiku.
const USE_FALLBACKS = !/haiku/i.test(MODEL);

const FALLBACK_REPLY = "Sorry, I'm having trouble right now. Please try again in a moment, or ask for a person and I'll connect you.";
const REFUSAL_REPLY = "I can't help with that here. I can help with your Novotel bill, data, plan, roaming, SIM, outages or a fault, or connect you with a person.";
const LIMIT_REPLY = "We've covered a lot in this chat. To make sure you get the right help, I'd like to connect you with a specialist. Would that be okay?";

function createNova({ client = createClient(), log = () => {} } = {}) {
  // Static prefix (tools -> system) so it is cached across every chat.
  const system = [{ type: "text", text: buildSystemPrompt(), cache_control: { type: "ephemeral" } }];

  function newChat() {
    return { session: createSession(), messages: [], turn: 0, handoff: null };
  }

  async function callModel(messages) {
    return client.beta.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // if a request is declined, the API retries it on a fallback model
      ...(USE_FALLBACKS ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
      output_config: { effort: EFFORT },
      cache_control: { type: "ephemeral" }, // also cache the growing conversation
      system,
      tools: TOOL_DEFINITIONS,
      messages,
    });
  }

  async function send(chat, rawText) {
    chat.turn += 1;
    const input = checkInput(rawText);
    if (chat.turn > LIMITS.MAX_TURNS_PER_CHAT) return finish(chat, LIMIT_REPLY, input);

    // History is append-only: everything the model produced goes back unchanged.
    chat.messages.push({ role: "user", content: input.text });
    const ctx = { turn: chat.turn, lastUserText: input.text, toolCallsThisTurn: 0 };

    for (let i = 0; i < MAX_MODEL_CALLS_PER_TURN; i++) {
      let response;
      try {
        response = await callModel(chat.messages);
      } catch (err) {
        if (err instanceof Anthropic.RateLimitError) log("rate limited", err.status);
        else if (err instanceof Anthropic.APIError) log("api error", err.status, err.message);
        else log("network error", String(err));
        if (i === 0) { chat.messages.pop(); chat.turn -= 1; } // nothing happened yet; the customer can resend
        return { reply: FALLBACK_REPLY, error: true };
      }
      log("usage", response.usage);
      if (response.content.length) chat.messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason === "refusal") return finish(chat, REFUSAL_REPLY, input);
      if (response.stop_reason === "pause_turn") continue;

      const toolUses = response.content.filter((b) => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
        const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
        return finish(chat, text || FALLBACK_REPLY, input);
      }

      // Run every tool call and return all results in one user message.
      const results = toolUses.map((tu) => {
        const result = guardedRunTool(chat.session, tu.name, tu.input || {}, ctx);
        log("tool", tu.name, JSON.stringify(tu.input), "->", result.ok === false ? result.error : result.status || "ok");
        if (tu.name === "handoff_to_human" && result.ok) chat.handoff = { ticket: result.ticket, wait_minutes: result.estimated_wait_minutes };
        return { type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result), ...(result.ok === false ? { is_error: true } : {}) };
      });
      chat.messages.push({ role: "user", content: results });
    }
    return finish(chat, FALLBACK_REPLY, input);
  }

  function finish(chat, text, input) {
    return {
      reply: checkOutput(text, { emergency: input.emergency, cardRedacted: input.card_redacted }),
      handoff: chat.handoff,
      verified: !!chat.session.verified,
    };
  }

  return { newChat, send, MODEL };
}

module.exports = { createNova };
