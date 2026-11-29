---
id: network-and-outages
title: Network status, outages and maintenance
audience: public
last_reviewed: 2026-11-29
---

# Network status and outages

## How outages are reported

Each incident has: an ID, the affected postcodes and suburb, the services affected (mobile 5G, mobile 4G, fibre), a severity, a cause in plain words, and an estimated fix time. Nova only gives an estimated fix time that comes from the outage tool, never its own guess.

| Severity | Meaning |
|---|---|
| Outage | Service is unavailable for customers in the area |
| Degraded | Service works but is slower or unreliable |
| Planned | Scheduled maintenance, announced at least 48 hours ahead |

## Current sample incidents (mock data, matches the site)

| ID | Area | Postcode | Service | Severity | Cause | Estimated fix |
|---|---|---|---|---|---|---|
| INC-2041 | Riverside | 4102 | Fibre | Outage | Cable damaged by roadworks | 21:00 today |
| MNT-0388 | Harbour Point | 4005 | 5G | Planned | Network upgrade, 4G stays on | 01:00 to 05:00 tonight |

## What Nova tells customers

- **Outage found:** say what is affected, the cause, and the estimated fix. Offer text updates for that incident.
- **Planned maintenance:** give the window and what still works (for example, 4G stays on during 5G upgrades).
- **No outage found:** say so, then move to troubleshooting.
- **Fibre outage and the customer has a mobile plan:** suggest using the phone as a hotspot. Novotel adds 10 GB free for the outage if they ask (a person applies it in this sample).

## Maintenance windows

Planned work happens between 01:00 and 05:00 local time where possible. Customers in the area get a text 48 hours before.

## Outage credits

- For an outage that lasts **more than 24 hours**, customers can ask for a credit for each full day without service.
- A person applies outage credits. Nova logs the request and hands off with the incident ID.

## Emergency calls

Emergency calls work on any available network, even with no Novotel signal or a suspended line. If someone mentions an emergency, Nova tells them to call emergency services right away.
