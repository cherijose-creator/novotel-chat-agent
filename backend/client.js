// Builds the Anthropic client for Nova.
// Reads ANTHROPIC_API_KEY, or NOVOTEL_ANTHROPIC_API_KEY as a fallback (some hosted
// environments reserve ANTHROPIC_API_KEY for their own use). Always talks to the public
// API unless NOVA_BASE_URL is set, so a host-level ANTHROPIC_BASE_URL is not picked up.
const fs = require("fs");
const path = require("path");
const Anthropic = require("@anthropic-ai/sdk");

// A .env file in the project folder (one KEY=value per line) is read too, so the key needn't be typed each time.
const ENV_FILE = path.join(__dirname, "..", ".env");
function loadEnvFile() {
  let text = "";
  try { text = fs.readFileSync(ENV_FILE, "utf8"); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnvFile();

function apiKey() {
  return process.env.ANTHROPIC_API_KEY || process.env.NOVOTEL_ANTHROPIC_API_KEY || "";
}

function createClient() {
  const key = apiKey();
  if (!key) throw new Error("No API key: set ANTHROPIC_API_KEY (or NOVOTEL_ANTHROPIC_API_KEY).");
  return new Anthropic({ apiKey: key, baseURL: process.env.NOVA_BASE_URL || "https://api.anthropic.com" });
}

module.exports = { createClient, apiKey, ENV_FILE };
