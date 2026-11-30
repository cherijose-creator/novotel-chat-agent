// Novotel demo server: serves the website and Nova's chat endpoint.
//   npm start    then open http://localhost:3000 (asks for your API key the first time and saves it in .env)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createNova } = require("./agent");

const PORT = Number(process.env.PORT) || 3000;
const SITE = path.join(__dirname, "..", "site", "index.html");
const CHAT_TTL_MS = 30 * 60 * 1000;
const MAX_BODY = 10_000;

function startServer({ nova = createNova({ log: (...a) => process.env.NOVA_DEBUG && console.log("[nova]", ...a) }), port = PORT } = {}) {
  const chats = new Map(); // chatId -> { chat, lastSeen }

  setInterval(() => {
    const now = Date.now();
    for (const [id, c] of chats) if (now - c.lastSeen > CHAT_TTL_MS) chats.delete(id);
  }, 60_000).unref();

  const json = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return fs.createReadStream(SITE).pipe(res);
    }
    if (req.method === "GET" && req.url === "/api/health") return json(res, 200, { ok: true, model: nova.MODEL });

    if (req.method === "POST" && req.url === "/api/chat") {
      let body = "";
      req.on("data", (d) => { body += d; if (body.length > MAX_BODY) req.destroy(); });
      req.on("end", async () => {
        let data;
        try { data = JSON.parse(body); } catch { return json(res, 400, { error: "Send JSON: { chatId, message }" }); }
        const message = typeof data.message === "string" ? data.message.trim() : "";
        if (!message) return json(res, 400, { error: "Message is empty." });

        let id = typeof data.chatId === "string" && chats.has(data.chatId) ? data.chatId : null;
        if (!id) { id = crypto.randomUUID(); chats.set(id, { chat: nova.newChat(), busy: false }); }
        const entry = chats.get(id);
        entry.lastSeen = Date.now();
        if (entry.busy) return json(res, 429, { chatId: id, error: "Still answering your last message." });

        entry.busy = true;
        try {
          const out = await nova.send(entry.chat, message);
          json(res, 200, { chatId: id, ...out });
        } catch (err) {
          console.error(err);
          json(res, 500, { chatId: id, reply: "Sorry, something went wrong. Please try again." });
        } finally {
          entry.busy = false;
        }
      });
      return;
    }
    json(res, 404, { error: "Not found" });
  });

  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

async function askForKey() {
  const { apiKey, ENV_FILE } = require("./client");
  if (apiKey()) return;
  const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout });
  const key = (await new Promise((r) => rl.question("Paste your Anthropic API key and press Enter: ", r))).trim();
  rl.close();
  if (!key) { console.log("No key given, so Nova can't answer. Run npm start again when you have one."); process.exit(1); }
  fs.appendFileSync(ENV_FILE, `ANTHROPIC_API_KEY=${key}\n`, { mode: 0o600 });
  process.env.ANTHROPIC_API_KEY = key;
  console.log("Saved in the .env file in this folder, so you won't be asked again.");
}

if (require.main === module) {
  askForKey()
    .then(() => startServer())
    .then((s) => console.log(`Novotel demo running. Open http://localhost:${s.address().port} in your browser. Press Ctrl+C to stop.`));
}

module.exports = { startServer };
