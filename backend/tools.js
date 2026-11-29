// Novotel mock tools for Claude tool use.
//   TOOL_DEFINITIONS  -> pass as `tools` in the Messages API request
//   createSession()   -> one per chat conversation (holds identity + pending confirmations)
//   runTool(session, name, input) -> returns a JSON-serialisable result for the tool_result block
//
// Safety is enforced here, not only in the prompt:
//   * account tools refuse until the customer passes the one-time code
//   * plan changes and credits are account-holder only
//   * anything that costs money or changes service is two-phase: the first call returns a summary and
//     a confirmation_token; only a second call with that token does it. Step 5 should only allow the
//     second call after a real "yes" from the customer.
//   * SIM-swap risk, fees, cancellation and over-limit credits return needs_human instead of acting.
const crypto = require("crypto");
const D = require("./mock-data");

let db = structuredClone(D.ACCOUNTS);
function resetMockData() { db = structuredClone(D.ACCOUNTS); }

// ---------- helpers ----------
const r2 = (n) => Math.round(n * 100) / 100;
const digits = (s) => String(s || "").replace(/\D/g, "");
const ending = (msisdn) => `mobile ending ${msisdn.slice(-4)}`;
const sum = (lines) => r2(lines.reduce((t, l) => t + l.amount, 0));
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const err = (code, message, extra = {}) => ({ ok: false, error: code, message, ...extra });
const needsHuman = (reason, message) => ({ ok: false, error: "needs_human", handoff_reason: reason, message });

function nextCycleDate(day) {
  const t = new Date(D.TODAY);
  let d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), day));
  if (d <= t) d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, day));
  return d.toISOString().slice(0, 10);
}

// Plus gives 2 free Travel Pass days per billing cycle. Count them per cycle the trip falls in:
// the current cycle has travel_days_used already spent, later cycles start fresh.
function freeTravelDays(account, line, startDate, days) {
  const current = nextCycleDate(account.cycle_start_day);
  const used = {};
  let free = 0;
  for (let i = 0; i < days; i++) {
    const d = new Date(new Date(startDate).getTime() + i * 86400000);
    let c = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), account.cycle_start_day));
    if (c > d) c = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, account.cycle_start_day));
    const key = c.toISOString().slice(0, 10);
    if (used[key] === undefined) used[key] = key < current ? line.travel_days_used : 0;
    if (used[key] < 2) { used[key]++; free++; }
  }
  return free;
}

function findAccount(phoneOrAccount) {
  const raw = String(phoneOrAccount || "").trim().toUpperCase();
  if (db[raw]) return { account: db[raw], line: db[raw].lines.find((l) => l.role === "holder") };
  const num = digits(raw);
  for (const a of Object.values(db)) {
    const line = a.lines.find((l) => l.msisdn === num);
    if (line) return { account: a, line };
  }
  return null;
}

function requireVerified(s, { holderOnly = false } = {}) {
  if (!s.verified) return err("not_verified", "Verify the customer first with start_verification and check_verification_code.");
  if (holderOnly && s.verified.role !== "holder")
    return err("not_account_holder", "Only the account holder can do this. The customer is an authorised user.");
  return null;
}
const acct = (s) => db[s.verified.accountId];

function pickLine(s, lineId, { ownOnly = false } = {}) {
  const a = acct(s);
  const id = lineId || s.verified.lineId;
  const line = a.lines.find((l) => l.id === id || l.msisdn === digits(id));
  if (!line) return { error: err("line_not_found", `No line ${lineId} on this account.`, { lines: a.lines.map((l) => l.id) }) };
  if (ownOnly && s.verified.role !== "holder" && line.id !== s.verified.lineId)
    return { error: err("not_permitted", "Authorised users can only manage their own line.") };
  return { line, account: a };
}

// Two-phase confirmation for actions that cost money or change service.
function confirmGate(s, tool, input, summary) {
  const { confirmation_token, ...rest } = input;
  const key = tool + ":" + JSON.stringify(rest, Object.keys(rest).sort());
  if (!confirmation_token) {
    const token = "CONF-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    s.pending[token] = { key, expires: Date.now() + 10 * 60 * 1000 };
    return { done: false, result: { ok: true, status: "needs_confirmation", summary, confirmation_token: token,
      instruction: "Tell the customer the summary exactly and ask for a clear yes. Only then call this tool again with the same inputs and this confirmation_token." } };
  }
  const p = s.pending[confirmation_token];
  if (!p || p.key !== key || p.expires < Date.now())
    return { done: false, result: err("invalid_confirmation", "Token missing, expired, or the inputs changed. Get a new summary and confirm again.") };
  delete s.pending[confirmation_token];
  return { done: true };
}

function zoneFor(country) {
  const c = String(country || "").trim().toLowerCase();
  for (const [z, info] of Object.entries(D.ROAMING.zones)) if (info.countries.includes(c)) return z;
  return "3";
}

function outagesFor(postcode) {
  return D.INCIDENTS.filter((i) => i.postcodes.includes(String(postcode)));
}

function lineUsage(a, l) {
  const p = D.PLANS[l.plan];
  const addonGb = l.usage.addons.reduce((t, x) => t + x.gb, 0);
  const out = { line_id: l.id, msisdn: l.msisdn, user: l.user, plan: p.name, used_gb: l.usage.data_gb, resets_on: nextCycleDate(a.cycle_start_day) };
  if (p.data_gb == null) {
    Object.assign(out, { allowance: "unlimited", priority_gb: p.priority_gb, priority_left_gb: r2(Math.max(0, p.priority_gb - l.usage.data_gb)),
      hotspot_used_gb: l.usage.hotspot_gb, hotspot_allowance_gb: p.hotspot_gb, slowed: false });
  } else {
    const total = p.data_gb + l.usage.rollover_gb + addonGb;
    Object.assign(out, { allowance_gb: p.data_gb, rollover_gb: l.usage.rollover_gb, addon_gb: addonGb, total_gb: total,
      remaining_gb: r2(Math.max(0, total - l.usage.data_gb)), slowed: l.usage.data_gb >= total,
      slowed_speed_mbps: l.usage.data_gb >= total ? p.slowed_mbps : null });
  }
  return out;
}

// ---------- tool definitions ----------
const lineIdProp = { type: "string", description: "Line id (e.g. L1) or mobile number. Defaults to the verified caller's own line." };
const tokenProp = { type: "string", description: "Leave out on the first call. Pass the token from the needs_confirmation result only after the customer says yes." };

const TOOL_DEFINITIONS = [
  // Identity
  { name: "start_verification", description: "Start identity verification. Sends a 6-digit one-time code by text to the mobile number on file. Needed before any account-specific tool.",
    input_schema: { type: "object", properties: { phone_or_account: { type: "string", description: "Mobile number (e.g. 0400 111 222) or account number (e.g. NV-100234)." } }, required: ["phone_or_account"] } },
  { name: "check_verification_code", description: "Check the one-time code the customer typed. Three wrong codes lock verification for 30 minutes.",
    input_schema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } },

  // Public, no verification
  { name: "check_outage", description: "Check for outages or planned maintenance by 4-digit postcode. No verification needed.",
    input_schema: { type: "object", properties: { postcode: { type: "string" } }, required: ["postcode"] } },
  { name: "get_roaming_rates", description: "Get the roaming zone, Travel Pass price and pay-as-you-go rates for a country. No verification needed; adds plan-specific notes if verified.",
    input_schema: { type: "object", properties: { country: { type: "string" } }, required: ["country"] } },
  { name: "handoff_to_human", description: "Transfer the chat to a human specialist with a short summary so the customer does not repeat themselves. Use whenever the customer asks for a person or a rule requires it.",
    input_schema: { type: "object", properties: {
      reason: { type: "string", enum: ["customer_request", "payment_arrangement", "billing_dispute", "credit_over_limit", "plan_change_fee", "cancellation_or_port_out",
        "sim_swap_risk", "lost_or_stolen", "fraud_suspected", "technical_unresolved", "technician_needed", "outage_credit", "verification_failed", "other"] },
      summary: { type: "string", description: "2 to 4 sentences: who, what they want, what was already checked or tried." },
      priority: { type: "string", enum: ["normal", "high"] } }, required: ["reason", "summary"] } },

  // Account reads (verified)
  { name: "get_account_overview", description: "Account holder, status, the caller's role, lines with plans, autopay and home fibre.",
    input_schema: { type: "object", properties: {} } },
  { name: "get_bill_summary", description: "Current balance, latest bill, due date, days past due, last payment, failed payment attempts, and the estimated next bill.",
    input_schema: { type: "object", properties: {} } },
  { name: "list_statements", description: "List recent statements with id, period, total and status.",
    input_schema: { type: "object", properties: {} } },
  { name: "get_bill_line_items", description: "Itemised lines of a statement. Use statement_id 'NEXT' for the estimated upcoming bill.",
    input_schema: { type: "object", properties: { statement_id: { type: "string" } }, required: ["statement_id"] } },
  { name: "compare_bills", description: "Explain what changed between two statements, grouped by charge type. Defaults to the latest statement vs the next estimate (or the one before).",
    input_schema: { type: "object", properties: { from_statement_id: { type: "string" }, to_statement_id: { type: "string" } } } },
  { name: "get_usage", description: "Data used, allowance, remaining, slowed status, hotspot and reset date, for one line or all lines.",
    input_schema: { type: "object", properties: { line_id: { type: "string", description: "Leave out for all lines." } } } },
  { name: "list_data_addons", description: "Data packs available for a line, with prices.",
    input_schema: { type: "object", properties: { line_id: lineIdProp } } },
  { name: "list_eligible_plans", description: "Plans a line can move to, with price difference per cycle, start date and any restriction.",
    input_schema: { type: "object", properties: { line_id: lineIdProp } } },
  { name: "get_line_roaming_status", description: "Whether roaming is on and how many free Travel Pass days are left this cycle.",
    input_schema: { type: "object", properties: { line_id: lineIdProp } } },
  { name: "get_sim_status", description: "SIM and eSIM cards on a line with status, and whether the device supports eSIM.",
    input_schema: { type: "object", properties: { line_id: lineIdProp } } },
  { name: "get_line_status", description: "Troubleshooting snapshot: line status, restrictions, slowed data, SIM active, outages at the account postcode, fibre router status.",
    input_schema: { type: "object", properties: { line_id: lineIdProp } } },

  // Actions (verified). Costly or service-changing ones are two-phase.
  { name: "add_data_addon", description: "Add a data pack to a line. Costs money: two-phase confirmation.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, addon_id: { type: "string", enum: D.DATA_ADDONS.map((a) => a.id) }, confirmation_token: tokenProp }, required: ["addon_id"] } },
  { name: "change_plan", description: "Change a line's plan, starting next billing cycle. Account holder only. Two-phase confirmation.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, new_plan_id: { type: "string", enum: Object.keys(D.PLANS) }, confirmation_token: tokenProp }, required: ["new_plan_id"] } },
  { name: "add_travel_pass", description: "Book Travel Pass days for a trip. Costs money: two-phase confirmation.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, country: { type: "string" }, start_date: { type: "string", description: "YYYY-MM-DD" },
      days: { type: "integer", minimum: 1, maximum: 30 }, confirmation_token: tokenProp }, required: ["country", "start_date", "days"] } },
  { name: "set_roaming_enabled", description: "Turn roaming on or off for a line. Free.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, enabled: { type: "boolean" } }, required: ["enabled"] } },
  { name: "activate_sim", description: "Activate a SIM that was ordered on this account (moves the number to it). Two-phase confirmation. Refuses with needs_human on SIM-swap risk.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, iccid: { type: "string", description: "19-20 digit SIM number starting 8961." }, confirmation_token: tokenProp }, required: ["iccid"] } },
  { name: "send_esim_qr", description: "Send an eSIM QR code to the verified email on file (never to a new address). Max 3 per day. Refuses with needs_human on SIM-swap risk.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, device: { type: "string", description: "Phone model the eSIM is for, if different from the one on file." } } } },
  { name: "run_line_test", description: "Run a remote test on the mobile line or home fibre (mocked).",
    input_schema: { type: "object", properties: { service: { type: "string", enum: ["mobile", "fibre"] }, line_id: lineIdProp }, required: ["service"] } },
  { name: "apply_goodwill_credit", description: "Apply a goodwill credit of up to $10, once per account per 12 months, for a correctly billed but confusing charge. Account holder only. Over the limit returns needs_human.",
    input_schema: { type: "object", properties: { amount: { type: "number" }, reason: { type: "string" } }, required: ["amount", "reason"] } },
  { name: "suspend_line", description: "Suspend a line straight away, e.g. lost or stolen phone. Free, but stops service: two-phase confirmation.",
    input_schema: { type: "object", properties: { line_id: lineIdProp, reason: { type: "string", enum: ["lost", "stolen"] }, confirmation_token: tokenProp }, required: ["reason"] } },
  { name: "send_payment_link", description: "Send a secure payment link to the app and email on file. Never take card details in chat.",
    input_schema: { type: "object", properties: {} } },
  { name: "subscribe_outage_updates", description: "Text the verified mobile number with updates for an incident.",
    input_schema: { type: "object", properties: { incident_id: { type: "string" } }, required: ["incident_id"] } },
];

// ---------- handlers ----------
const H = {
  start_verification(s, { phone_or_account }) {
    if (s.otp?.lockedUntil > Date.now()) return err("locked", "Verification is locked for 30 minutes after 3 wrong codes. Offer a person.");
    const found = findAccount(phone_or_account);
    if (!found) return err("not_found", "No account matches that number. Ask the customer to check it.");
    s.otp = { accountId: found.account.id, lineId: found.line.id, role: found.line.role, name: found.line.user, attempts: 0 };
    return { ok: true, code_sent_to: ending(found.line.msisdn), message: "A 6-digit code was sent. Ask the customer to type it." };
  },

  check_verification_code(s, { code }) {
    if (!s.otp) return err("no_code_sent", "Call start_verification first.");
    if (s.otp.lockedUntil > Date.now()) return err("locked", "Verification is locked. Offer a person.");
    if (digits(code) !== D.MOCK_OTP) {
      s.otp.attempts += 1;
      if (s.otp.attempts >= 3) { s.otp.lockedUntil = Date.now() + 30 * 60 * 1000; return err("locked", "Third wrong code. Locked for 30 minutes. Offer a person.", { suggest: "handoff_to_human:verification_failed" }); }
      return err("wrong_code", `That code is not right. ${3 - s.otp.attempts} tries left.`);
    }
    s.verified = { accountId: s.otp.accountId, lineId: s.otp.lineId, role: s.otp.role, name: s.otp.name };
    s.otp = null;
    return { ok: true, verified: true, name: s.verified.name, role: s.verified.role, account_id: s.verified.accountId };
  },

  check_outage(s, { postcode }) {
    if (!/^\d{4}$/.test(String(postcode))) return err("bad_postcode", "Postcodes are 4 digits.");
    const list = outagesFor(postcode);
    return { ok: true, postcode, incidents: list, none_found: list.length === 0 };
  },

  get_roaming_rates(s, { country }) {
    const zone = zoneFor(country);
    const z = D.ROAMING.zones[zone];
    const out = { ok: true, country, zone, travel_pass_per_day: z.travel_pass, travel_pass_available: z.travel_pass != null,
      payg: z.payg, texts_received: "free", payg_data_cap: D.ROAMING.payg_data_cap };
    if (s.verified) {
      const l = acct(s).lines.find((x) => x.id === s.verified.lineId);
      if (l.plan === "unlimited" && zone === "1") out.plan_note = "Zone 1 is included on Unlimited. No Travel Pass needed.";
      if (l.plan === "plus") out.plan_note = `Plus includes 2 free Travel Pass days per cycle. ${2 - l.travel_days_used} left this cycle.`;
    }
    return out;
  },

  handoff_to_human(s, { reason, summary, priority = "normal" }) {
    const ticket = "HO-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    s.handoffs.push({ ticket, reason, summary, priority, account: s.verified?.accountId || null });
    return { ok: true, ticket, estimated_wait_minutes: priority === "high" ? 2 : 6, message: "A specialist will join this chat with your summary." };
  },

  get_account_overview(s) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    return { ok: true, account_id: a.id, holder: a.holder, status: a.status, caller: s.verified.name, caller_role: s.verified.role,
      autopay: a.autopay, paperless: a.paperless, email_on_file: a.email, postcode: a.postcode,
      lines: a.lines.map((l) => ({ id: l.id, msisdn: l.msisdn, user: l.user, plan: D.PLANS[l.plan].name, status: l.status, device: l.device, device_plan: l.device_plan })),
      fibre: a.fibre || null, next_cycle_starts: nextCycleDate(a.cycle_start_day) };
  },

  get_bill_summary(s) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    const latest = a.statements[a.statements.length - 1];
    const unpaid = a.statements.filter((x) => x.status === "overdue" || x.status === "open");
    const extras = sum(a.extra_charges || []);
    const balance = r2(unpaid.reduce((t, x) => t + sum(x.lines), 0) + extras);
    const overdue = a.statements.find((x) => x.status === "overdue");
    const paid = a.statements.filter((x) => x.status === "paid").pop();
    const failed = a.payment_attempts.filter((p) => p.result === "declined");
    return { ok: true, balance_owing: balance,
      latest_bill: { id: latest.id, period: latest.period, total: sum(latest.lines), issued: latest.issued, due: latest.due, status: latest.status },
      days_past_due: overdue ? daysBetween(overdue.due, D.TODAY) : 0,
      extra_charges: a.extra_charges || [],
      last_payment: paid ? { amount: sum(paid.lines), date: paid.paid_on, method: a.autopay ? "autopay" : "manual" } : null,
      failed_payments: failed,
      next_bill_estimate: a.next_statement ? { total: sum(a.next_statement.lines), issued: a.next_statement.issued, due: a.next_statement.due } : null,
      flags: { two_failed_payments: failed.length >= 2, suspended: a.status === "suspended", past_due_over_30: overdue ? daysBetween(overdue.due, D.TODAY) > 30 : false } };
  },

  list_statements(s) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    const list = a.statements.map((x) => ({ id: x.id, period: x.period, issued: x.issued, due: x.due, total: sum(x.lines), status: x.status }));
    if (a.next_statement) list.push({ id: "NEXT", period: a.next_statement.period, issued: a.next_statement.issued, total: sum(a.next_statement.lines), status: "estimate" });
    return { ok: true, statements: list, pdf_note: `PDFs are in the app. A link can be sent to ${a.email} only.` };
  },

  get_bill_line_items(s, { statement_id }) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    const st = String(statement_id).toUpperCase() === "NEXT" ? a.next_statement : a.statements.find((x) => x.id === statement_id);
    if (!st) return err("statement_not_found", "No such statement. Use list_statements.");
    const total = sum(st.lines);
    return { ok: true, id: st.id, period: st.period, status: st.status, lines: st.lines, total, tax_included: r2(total / 11) };
  },

  compare_bills(s, { from_statement_id, to_statement_id }) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    const get = (id) => (String(id).toUpperCase() === "NEXT" ? a.next_statement : a.statements.find((x) => x.id === id));
    const sts = a.statements;
    const to = to_statement_id ? get(to_statement_id) : a.next_statement || sts[sts.length - 1];
    const from = from_statement_id ? get(from_statement_id) : a.next_statement ? sts[sts.length - 1] : sts[sts.length - 2];
    if (!to || !from) return err("statement_not_found", "Need two statements to compare.");
    const byType = (st) => st.lines.reduce((m, l) => ((m[l.type] = r2((m[l.type] || 0) + l.amount)), m), {});
    const f = byType(from), t = byType(to);
    const changes = [...new Set([...Object.keys(f), ...Object.keys(t)])]
      .map((type) => ({ type, before: f[type] || 0, after: t[type] || 0, change: r2((t[type] || 0) - (f[type] || 0)), lines_now: to.lines.filter((l) => l.type === type) }))
      .filter((c) => c.change !== 0);
    return { ok: true, from: { id: from.id, total: sum(from.lines) }, to: { id: to.id, total: sum(to.lines) }, total_change: r2(sum(to.lines) - sum(from.lines)), changes };
  },

  get_usage(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    if (line_id) { const p = pickLine(s, line_id); if (p.error) return p.error; return { ok: true, lines: [lineUsage(a, p.line)] }; }
    return { ok: true, lines: a.lines.map((l) => lineUsage(a, l)) };
  },

  list_data_addons(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id); if (p.error) return p.error;
    if (p.line.plan === "unlimited") return { ok: true, addons: [], note: "Unlimited has no data packs." };
    return { ok: true, line_id: p.line.id, addons: D.DATA_ADDONS, valid_until: nextCycleDate(p.account.cycle_start_day), note: "Pack data does not roll over." };
  },

  list_eligible_plans(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id); if (p.error) return p.error;
    const cur = D.PLANS[p.line.plan];
    const plans = Object.values(D.PLANS).filter((x) => x.id !== cur.id).map((x) => {
      const blocked = p.line.device_plan && x.id === "lite";
      return { ...x, price_change_per_cycle: r2(x.price - cur.price), starts_on: nextCycleDate(p.account.cycle_start_day),
        eligible: !blocked, restriction: blocked ? "Device payment plan: cannot go below Plus until the device is paid off. Needs a person." : null };
    });
    return { ok: true, line_id: p.line.id, current_plan: cur, plans, caller_can_change: s.verified.role === "holder" };
  },

  get_line_roaming_status(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id); if (p.error) return p.error;
    const l = p.line;
    return { ok: true, line_id: l.id, roaming_enabled: l.roaming_enabled, plan: D.PLANS[l.plan].name,
      free_travel_days_left: l.plan === "plus" ? 2 - l.travel_days_used : 0,
      free_days_reset_on: l.plan === "plus" ? nextCycleDate(p.account.cycle_start_day) : null, zone1_included: l.plan === "unlimited", bookings: l.travel_bookings || [] };
  },

  get_sim_status(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id); if (p.error) return p.error;
    const l = p.line;
    return { ok: true, line_id: l.id, msisdn: l.msisdn, device: l.device,
      device_supports_esim: D.ESIM_DEVICES.some((d) => l.device.toLowerCase().includes(d)), sims: l.sims };
  },

  get_line_status(s, { line_id }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id); if (p.error) return p.error;
    const a = p.account, l = p.line, u = lineUsage(a, l);
    const overdue = a.statements.find((x) => x.status === "overdue");
    const dpd = overdue ? daysBetween(overdue.due, D.TODAY) : 0;
    return { ok: true, line_id: l.id, line_status: l.status, account_status: a.status, days_past_due: dpd,
      outgoing_restricted: dpd >= 14, suspended: dpd >= 30 || l.status === "suspended",
      data_slowed: u.slowed, sim_active: l.sims.some((x) => x.status === "active"),
      outages_at_account_postcode: outagesFor(a.postcode),
      fibre: a.fibre ? { plan: a.fibre.plan, router_status: a.fibre.router_status, outages: outagesFor(a.fibre.address_postcode) } : null };
  },

  add_data_addon(s, input) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, input.line_id, { ownOnly: true }); if (p.error) return p.error;
    if (p.line.plan === "unlimited") return err("not_available", "Unlimited has no data packs.");
    const addon = D.DATA_ADDONS.find((x) => x.id === input.addon_id);
    if (!addon) return err("addon_not_found", "Unknown data pack.");
    const until = nextCycleDate(p.account.cycle_start_day);
    const g = confirmGate(s, "add_data_addon", { ...input, line_id: p.line.id },
      `Add the ${addon.name} to ${ending(p.line.msisdn)} for $${addon.price.toFixed(2)}, charged on your next bill. It lasts until ${until} and does not roll over.`);
    if (!g.done) return g.result;
    p.line.usage.addons.push({ id: addon.id, gb: addon.gb, added: D.TODAY });
    return { ok: true, status: "done", added: addon, valid_until: until, usage: lineUsage(p.account, p.line) };
  },

  change_plan(s, input) {
    const e = requireVerified(s, { holderOnly: true }); if (e) return e;
    const p = pickLine(s, input.line_id); if (p.error) return p.error;
    const cur = D.PLANS[p.line.plan], nw = D.PLANS[input.new_plan_id];
    if (!nw) return err("plan_not_found", "Unknown plan.");
    if (nw.id === cur.id) return err("same_plan", `The line is already on ${cur.name}.`);
    if (p.line.device_plan && nw.id === "lite")
      return needsHuman("plan_change_fee", "This line has a device payment plan and cannot go below Plus until it is paid off. Hand off to a person.");
    const starts = nextCycleDate(p.account.cycle_start_day);
    const diff = r2(nw.price - cur.price);
    const g = confirmGate(s, "change_plan", { ...input, line_id: p.line.id },
      `Change ${ending(p.line.msisdn)} from ${cur.name} ($${cur.price}) to ${nw.name} ($${nw.price}), ${diff >= 0 ? "+" : "-"}$${Math.abs(diff).toFixed(2)} per cycle, starting ${starts}. No fee.`);
    if (!g.done) return g.result;
    p.line.pending_plan = { plan: nw.id, starts_on: starts };
    return { ok: true, status: "scheduled", line_id: p.line.id, new_plan: nw.name, starts_on: starts, price_change_per_cycle: diff };
  },

  add_travel_pass(s, input) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, input.line_id, { ownOnly: true }); if (p.error) return p.error;
    const zone = zoneFor(input.country), z = D.ROAMING.zones[zone], l = p.line;
    if (z.travel_pass == null) return err("not_available", "Travel Pass is not available on cruise ships or flights. Pay-as-you-go rates apply.", { payg: z.payg });
    if (l.plan === "unlimited" && zone === "1") return { ok: true, status: "not_needed", message: "Zone 1 is included on Unlimited. No Travel Pass needed." };
    const free = l.plan === "plus" ? freeTravelDays(p.account, l, input.start_date, input.days) : 0;
    const paidDays = Math.max(0, input.days - free);
    const nextCycle = nextCycleDate(p.account.cycle_start_day);
    const maxCost = r2(paidDays * z.travel_pass);
    const g = confirmGate(s, "add_travel_pass", { ...input, line_id: l.id },
      `Travel Pass for ${input.country} (Zone ${zone}) on ${ending(l.msisdn)}, ${input.days} day(s) from ${input.start_date}. ` +
      (nextCycle && l.plan === "plus" && input.start_date >= nextCycle ? `These dates are in the next billing cycle (from ${nextCycle}), when the 2 free Plus days reset. ` : "") +
      (free ? `${Math.min(free, input.days)} free Plus day(s) used first. ` : "") +
      `Up to $${maxCost.toFixed(2)} ($${z.travel_pass} per day), only charged on days you use your phone there.`);
    if (!g.done) return g.result;
    l.travel_bookings = [...(l.travel_bookings || []), { country: input.country, zone, start_date: input.start_date, days: input.days }];
    if (!l.roaming_enabled) l.roaming_enabled = true;
    return { ok: true, status: "booked", zone, days: input.days, max_cost: maxCost, roaming_enabled: true };
  },

  set_roaming_enabled(s, { line_id, enabled }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id, { ownOnly: true }); if (p.error) return p.error;
    p.line.roaming_enabled = !!enabled;
    return { ok: true, line_id: p.line.id, roaming_enabled: p.line.roaming_enabled };
  },

  activate_sim(s, input) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, input.line_id, { ownOnly: true }); if (p.error) return p.error;
    const iccid = digits(input.iccid);
    if (!/^8961\d{15,16}$/.test(iccid)) return err("bad_iccid", "SIM numbers are 19 or 20 digits starting with 8961. Ask the customer to check the card holder.");
    if (daysBetween(p.account.contact_changed_on, D.TODAY) < 7)
      return needsHuman("sim_swap_risk", "Contact details changed in the last 7 days. A person must do extra checks before moving the number.");
    const sim = p.line.sims.find((x) => x.iccid === iccid);
    if (!sim) {
      const elsewhere = Object.values(db).some((a) => a.lines.some((l) => l.sims.some((x) => x.iccid === iccid)));
      return needsHuman("sim_swap_risk", elsewhere ? "That SIM belongs to a different account." : "That SIM was not ordered on this account. Hand off for extra checks.");
    }
    if (sim.status === "active") return { ok: true, status: "already_active", message: "This SIM is already active. Restart the phone." };
    const g = confirmGate(s, "activate_sim", { ...input, line_id: p.line.id, iccid },
      `Activate SIM ending ${iccid.slice(-4)} for ${ending(p.line.msisdn)}. Your current SIM will stop working once the new one is active (about 5 minutes, up to 2 hours).`);
    if (!g.done) return g.result;
    p.line.sims.forEach((x) => { if (x.status === "active") x.status = "deactivated"; });
    sim.status = "activating";
    return { ok: true, status: "activating", iccid_ending: iccid.slice(-4), eta_minutes: 5, next_step: "Insert the new SIM and restart the phone." };
  },

  send_esim_qr(s, { line_id, device }) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, line_id, { ownOnly: true }); if (p.error) return p.error;
    const model = (device || p.line.device).toLowerCase();
    if (!D.ESIM_DEVICES.some((d) => model.includes(d))) return err("device_not_compatible", `${device || p.line.device} is not on the eSIM compatible list. Offer a physical SIM.`);
    if (daysBetween(p.account.contact_changed_on, D.TODAY) < 7)
      return needsHuman("sim_swap_risk", "Contact details changed in the last 7 days. A person must do extra checks.");
    s.qrSent = (s.qrSent || 0) + 1;
    if (s.qrSent > 3) return err("limit_reached", "3 eSIM codes already sent today. Hand off if setup keeps failing.");
    return { ok: true, sent_to: p.account.email, line_id: p.line.id, message: "QR code sent. It works once. Settings > Mobile/Cellular > Add eSIM, on Wi-Fi." };
  },

  run_line_test(s, { service, line_id }) {
    const e = requireVerified(s); if (e) return e;
    const a = acct(s);
    if (service === "fibre") {
      if (!a.fibre) return err("no_fibre", "This account has no home fibre.");
      const out = outagesFor(a.fibre.address_postcode).filter((i) => i.service === "fibre");
      return { ok: true, service, result: out.length ? "fault_known_outage" : a.fibre.router_status === "solid_green" ? "pass" : "no_fibre_signal",
        router_status: a.fibre.router_status, related_incident: out[0]?.id || null };
    }
    const p = pickLine(s, line_id); if (p.error) return p.error;
    return { ok: true, service, line_id: p.line.id, result: p.line.status === "active" ? "pass" : "line_not_active",
      registered_on_network: p.line.status === "active", signal: "good", note: "Network side is fine. Continue with device steps." };
  },

  apply_goodwill_credit(s, { amount, reason }) {
    const e = requireVerified(s, { holderOnly: true }); if (e) return e;
    const a = acct(s);
    if (!(amount > 0)) return err("bad_amount", "Amount must be more than 0.");
    if (amount > 10) return needsHuman("credit_over_limit", "Credits over $10 need a person.");
    if (a.goodwill_credit_last && daysBetween(a.goodwill_credit_last, D.TODAY) < 365)
      return needsHuman("credit_over_limit", `A goodwill credit was already given on ${a.goodwill_credit_last}. Only one per 12 months.`);
    a.goodwill_credit_last = D.TODAY;
    return { ok: true, status: "applied", amount: r2(amount), reason, appears_on: "next bill" };
  },

  suspend_line(s, input) {
    const e = requireVerified(s); if (e) return e;
    const p = pickLine(s, input.line_id, { ownOnly: true }); if (p.error) return p.error;
    const g = confirmGate(s, "suspend_line", { ...input, line_id: p.line.id },
      `Suspend ${ending(p.line.msisdn)} now because the phone is ${input.reason}. Calls, texts and data stop until it is restored. No charge.`);
    if (!g.done) return g.result;
    p.line.status = "suspended";
    return { ok: true, status: "suspended", line_id: p.line.id, next_step: "Hand off to a person to block the device and send a replacement SIM." };
  },

  send_payment_link(s) {
    const e = requireVerified(s); if (e) return e;
    return { ok: true, sent_to: ["Novotel app", acct(s).email], expires_in_hours: 24 };
  },

  subscribe_outage_updates(s, { incident_id }) {
    const e = requireVerified(s); if (e) return e;
    const inc = D.INCIDENTS.find((i) => i.id === incident_id);
    if (!inc) return err("incident_not_found", "No such incident.");
    const l = acct(s).lines.find((x) => x.id === s.verified.lineId);
    return { ok: true, incident_id, updates_to: ending(l.msisdn) };
  },
};

function createSession() {
  return { verified: null, otp: null, pending: {}, handoffs: [] };
}

function runTool(session, name, input = {}) {
  const h = H[name];
  if (!h) return err("unknown_tool", `No tool named ${name}.`);
  try { return h(session, input || {}); }
  catch (e) { return err("tool_failed", "The system did not respond. Do not guess; offer to try again or hand off.", { detail: String(e.message || e) }); }
}

module.exports = { TOOL_DEFINITIONS, createSession, runTool, resetMockData };
