// Builds the Anthropic client for Nova.
// Reads ANTHROPIC_API_KEY, or NOVOTEL_ANTHROPIC_API_KEY as a fallback (some hosted
// environments reserve ANTHROPIC_API_KEY for their own use). Always talks to the public
// API unless NOVA_BASE_URL is set, so a host-level ANTHROPIC_BASE_URL is not picked up.
const Anthropic = require("@anthropic-ai/sdk");

function apiKey() {
  return process.env.ANTHROPIC_API_KEY || process.env.NOVOTEL_ANTHROPIC_API_KEY || "";
}

function createClient() {
  const key = apiKey();
  if (!key) throw new Error("No API key: set ANTHROPIC_API_KEY (or NOVOTEL_ANTHROPIC_API_KEY).");
  return new Anthropic({ apiKey: key, baseURL: process.env.NOVA_BASE_URL || "https://api.anthropic.com" });
}

module.exports = { createClient, apiKey };
