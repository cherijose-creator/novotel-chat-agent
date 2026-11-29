// Novotel mock data (fictional). Facts match /novotel/knowledge/*.md.
// "Today" for the mock is fixed so bills and due dates stay consistent.
const TODAY = "2026-11-29";

const PLANS = {
  lite:      { id: "lite", name: "Lite", price: 25, data_gb: 15, slowed_mbps: 1.5 },
  plus:      { id: "plus", name: "Plus", price: 40, data_gb: 60, slowed_mbps: 3, travel_days_included: 2 },
  unlimited: { id: "unlimited", name: "Unlimited", price: 60, data_gb: null, priority_gb: 100, hotspot_gb: 30, zone1_included: true },
};

const DATA_ADDONS = [
  { id: "data5", name: "5 GB pack", gb: 5, price: 5 },
  { id: "data10", name: "10 GB pack", gb: 10, price: 10 },
  { id: "data25", name: "25 GB pack", gb: 25, price: 20 },
];

const ROAMING = {
  zones: {
    "1": { travel_pass: 5, payg: { call_min: 0.5, text: 0.25, data_mb: 0.1 }, countries: ["usa", "united states", "canada", "mexico"] },
    "2": { travel_pass: 10, payg: { call_min: 1.0, text: 0.5, data_mb: 0.5 },
           countries: ["united kingdom", "uk", "switzerland", "norway", "japan", "south korea", "korea", "singapore", "new zealand",
             "austria", "belgium", "bulgaria", "croatia", "cyprus", "czechia", "czech republic", "denmark", "estonia", "finland", "france",
             "germany", "greece", "hungary", "ireland", "italy", "latvia", "lithuania", "luxembourg", "malta", "netherlands", "poland",
             "portugal", "romania", "slovakia", "slovenia", "spain", "sweden"] },
    "3": { travel_pass: 15, payg: { call_min: 2.0, text: 0.5, data_mb: 1.0 }, countries: [] },
    cruise: { travel_pass: null, payg: { call_min: 4.0, text: 1.0, data_mb: 2.5 }, countries: ["cruise", "ship", "in-flight", "flight", "plane"] },
  },
  payg_data_cap: 50,
};

const INCIDENTS = [
  { id: "INC-2041", area: "Riverside", postcodes: ["4102"], service: "fibre", severity: "outage",
    cause: "Cable damaged by roadworks", estimated_fix: "2026-11-29T21:00", started: "2026-11-29T09:40" },
  { id: "MNT-0388", area: "Harbour Point", postcodes: ["4005"], service: "5G", severity: "planned",
    cause: "Network upgrade. 4G stays on.", window: "2026-11-30T01:00 to 2026-11-30T05:00" },
];

const ACCOUNTS = {
  // 1. Happy path: two lines, a roaming day and a new line on the next bill. Has an authorised user.
  "NV-100234": {
    id: "NV-100234", holder: "Alex Morgan", email: "a***n@example.com", postcode: "4000",
    autopay: true, paperless: true, status: "active", cycle_start_day: 12,
    contact_changed_on: "2025-03-02", goodwill_credit_last: null, payment_attempts: [],
    lines: [
      { id: "L1", msisdn: "0400111222", user: "Alex Morgan", role: "holder", plan: "plus", status: "active",
        roaming_enabled: true, travel_days_used: 2, device: "Google Pixel 8", device_plan: null,
        usage: { data_gb: 37.2, rollover_gb: 0, hotspot_gb: 0, addons: [] },
        sims: [{ iccid: "8961000000000001123", type: "physical", status: "active" }] },
      { id: "L2", msisdn: "0400111999", user: "Riley Morgan", role: "authorised", plan: "lite", status: "active",
        roaming_enabled: true, travel_days_used: 0, device: "iPhone 13", device_plan: null, added_on: "2026-11-28",
        usage: { data_gb: 0.8, rollover_gb: 0, hotspot_gb: 0, addons: [] },
        sims: [{ iccid: "8961000000000001190", type: "esim", status: "active" }] },
    ],
    statements: [
      { id: "ST-234-1012", issued: "2026-10-12", due: "2026-10-26", period: "12 Oct to 10 Nov", status: "paid", paid_on: "2026-10-26",
        lines: [ { type: "plan", desc: "Plus, line 0400 111 222, 12 Oct to 10 Nov", amount: 40.0 },
                 { type: "credit", desc: "Autopay and paperless discount", amount: -5.0 } ] },
      { id: "ST-234-1112", issued: "2026-11-12", due: "2026-11-26", period: "12 Nov to 11 Dec", status: "paid", paid_on: "2026-11-26",
        lines: [ { type: "plan", desc: "Plus, line 0400 111 222, 12 Nov to 11 Dec", amount: 40.0 },
                 { type: "credit", desc: "Autopay and paperless discount", amount: -5.0 } ] },
    ],
    next_statement: { id: "NEXT", issued: "2026-12-12", due: "2026-12-26", period: "12 Dec to 10 Jan", status: "estimate",
      lines: [ { type: "plan", desc: "Plus, line 0400 111 222, 12 Dec to 10 Jan", amount: 40.0 },
               { type: "plan", desc: "Lite, line 0400 111 999, 12 Dec to 10 Jan", amount: 25.0 },
               { type: "multi_line_discount", desc: "2-line discount, $5 off each line", amount: -10.0 },
               { type: "proration", desc: "Line 0400 111 999 added 28 Nov, 14 days of Lite", amount: 11.67 },
               { type: "roaming", desc: "Zone 2 Travel Pass, Spain, 22 Nov (20 and 21 Nov used your 2 free Plus days)", amount: 10.0 },
               { type: "credit", desc: "Autopay and paperless discount", amount: -5.0 } ] },
  },

  // 2. Escalation path: past due, two failed payments, data used up, fibre in an outage area, goodwill already used.
  "NV-100587": {
    id: "NV-100587", holder: "Sam Lee", email: "s***e@example.com", postcode: "4102",
    autopay: false, paperless: true, status: "past_due", cycle_start_day: 6,
    contact_changed_on: "2024-08-19", goodwill_credit_last: "2026-05-10",
    payment_attempts: [ { date: "2026-11-20", amount: 70.0, result: "declined", reason: "card expired" },
                        { date: "2026-11-23", amount: 70.0, result: "declined", reason: "card expired" } ],
    fibre: { plan: "Fibre 100", price: 55, router_status: "flashing_orange", address_postcode: "4102" },
    lines: [
      { id: "L1", msisdn: "0400333444", user: "Sam Lee", role: "holder", plan: "lite", status: "active",
        roaming_enabled: false, travel_days_used: 0, device: "Samsung Galaxy A54", device_plan: null,
        usage: { data_gb: 15.0, rollover_gb: 0, hotspot_gb: 0, addons: [] },
        sims: [{ iccid: "8961000000000002210", type: "physical", status: "active" }] },
    ],
    statements: [
      { id: "ST-587-1006", issued: "2026-10-06", due: "2026-10-20", period: "6 Oct to 4 Nov", status: "paid", paid_on: "2026-10-19",
        lines: [ { type: "plan", desc: "Lite, line 0400 333 444", amount: 25.0 }, { type: "plan", desc: "Fibre 100", amount: 55.0 },
                 { type: "credit", desc: "Mobile and fibre bundle discount", amount: -10.0 } ] },
      { id: "ST-587-1106", issued: "2026-11-06", due: "2026-11-20", period: "6 Nov to 5 Dec", status: "overdue",
        lines: [ { type: "plan", desc: "Lite, line 0400 333 444", amount: 25.0 }, { type: "plan", desc: "Fibre 100", amount: 55.0 },
                 { type: "credit", desc: "Mobile and fibre bundle discount", amount: -10.0 } ] },
    ],
    extra_charges: [ { type: "late_fee", desc: "Late fee, 27 Nov", amount: 5.0 } ],
    next_statement: null,
  },

  // 3. Device plan and SIM path: Unlimited with a phone on payments, a new SIM waiting to be activated, trip to Japan.
  "NV-100912": {
    id: "NV-100912", holder: "Jordan Patel", email: "j***l@example.com", postcode: "4005",
    autopay: true, paperless: true, status: "active", cycle_start_day: 20,
    contact_changed_on: "2025-11-01", goodwill_credit_last: null, payment_attempts: [],
    lines: [
      { id: "L1", msisdn: "0400555666", user: "Jordan Patel", role: "holder", plan: "unlimited", status: "active",
        roaming_enabled: true, travel_days_used: 0, device: "iPhone 15",
        device_plan: { device: "iPhone 15", per_cycle: 30, cycles_left: 14, balance: 420 },
        usage: { data_gb: 48.3, rollover_gb: 0, hotspot_gb: 3.1, addons: [] },
        sims: [ { iccid: "8961000000000003301", type: "esim", status: "active" },
                { iccid: "8961000000000004471", type: "physical", status: "ordered", ordered_on: "2026-11-25" } ] },
    ],
    statements: [
      { id: "ST-912-1120", issued: "2026-11-20", due: "2026-12-04", period: "20 Nov to 19 Dec", status: "open",
        lines: [ { type: "plan", desc: "Unlimited, line 0400 555 666", amount: 60.0 },
                 { type: "one_time", desc: "iPhone 15 payment, 16 of 30", amount: 30.0 },
                 { type: "credit", desc: "Autopay and paperless discount", amount: -5.0 } ] },
    ],
    next_statement: null,
  },
};

const ESIM_DEVICES = ["iphone xs", "iphone xr", "iphone 11", "iphone 12", "iphone 13", "iphone 14", "iphone 15", "iphone 16",
  "pixel 3", "pixel 4", "pixel 5", "pixel 6", "pixel 7", "pixel 8", "pixel 9", "galaxy s20", "galaxy s21", "galaxy s22",
  "galaxy s23", "galaxy s24", "galaxy z fold", "galaxy z flip"];

const MOCK_OTP = "123456";

module.exports = { TODAY, PLANS, DATA_ADDONS, ROAMING, INCIDENTS, ACCOUNTS, ESIM_DEVICES, MOCK_OTP };
