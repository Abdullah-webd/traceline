# Evaluation

30 scenarios run through the real pipeline with live models on 2026-12-12. Prompts 2026-12-12.2; models gpt-6.2-sol, gpt-6-luna, gpt-6.2-astra.

Each scenario is a ticket, 9 to 13 real code changes from the 72 hours before it, a small Confluence space and a support queue. The changes come from one invented shop in `evals/world`. We wrote these scenarios ourselves and fixed problems they revealed, so read the numbers as a regression check, not as a promise about your incidents.

| Measure | Result |
| --- | --- |
| Right cause named first | 100% (30/30) |
| Right cause in the top three | 100% (30/30) |
| Score ranking alone, no model reading code | 47% (14/30) |
| No code to blame, and none blamed | 100% (4/4) |
| Right when confidence was high | 100% (5/5) |
| Matching postmortem or runbook found | 100% (12/12) |
| Matching customer tickets found | 94% |
| Unrelated tickets linked | 0 |
| Time, median and p95 | 27 s, 37 s |
| Cost, median and total | $0.034, $1.00 |

## Every scenario

| Scenario | Expected | Named | Confidence | Right |
| --- | --- | --- | --- | --- |
| Card payments failing with CARD_TOKEN_EXPIRED | pay-simplify-charge or pay-token-ttl | pay-simplify-charge | high | yes |
| PROVIDER_TIMEOUT on most charges | pay-timeout | pay-timeout | high | yes |
| Orders stay unpaid although the customer was charged | pay-webhook-json | pay-webhook-json | medium | yes |
| Customers refunded twice for the same order | pay-refund-check | pay-refund-check | medium | yes |
| Holiday promo code rejected | web-promo | web-promo | medium | yes |
| Cart shows negative totals for discounted items | web-discount | web-discount | medium | yes |
| Customers charged twice for one order | web-submit | web-submit | medium | yes |
| Delivery step freezes and hammers the rates API | web-shipping | web-shipping | medium | yes |
| Irish orders arrive without a postcode | web-address-bump | web-address-bump | medium | yes |
| Product prices do not match the amount charged | web-money | web-money | medium | yes |
| inventory-service timing out under normal load | inv-pool | inv-pool | high | yes |
| Reservations getting slower by the hour | inv-index | inv-index | medium | yes |
| Items sold out although the warehouse has plenty | inv-hold | inv-hold | medium | yes |
| We sold more units than we have | inv-reserve | inv-reserve | medium | yes |
| Customers can order stock that is reserved for shops | inv-sync | inv-sync | medium | yes |
| Customers receive the same order confirmation several times | not-dedupe | not-dedupe | medium | yes |
| No order emails for Swedish and Danish shoppers | not-locale | not-locale | medium | yes |
| Order emails arrive hours late | not-concurrency | not-concurrency | high | yes |
| Order emails bounce or land in spam | not-from | not-from | medium | yes |
| Everyone was signed out at noon | auth-keys | auth-keys | medium | yes |
| RATE_LIMITED errors for business customers | auth-ratelimit | auth-ratelimit | medium | yes |
| Mobile site cannot load anything | auth-cors | auth-cors | medium | yes |
| Nobody can sign in with the identity provider | auth-redirect | auth-redirect | medium | yes |
| prices are broken?? | web-discount | web-discount | medium | yes |
| All card payments down, provider returns 503 | no code change | no code change | medium | yes |
| Browsers warn that the site is not secure | no code change | no code change | medium | yes |
| Every service in eu-west unreachable | no code change | no code change | medium | yes |
| Site slow after the TV advert | no code change | no code change | medium | yes |
| Reservations time out waiting for a connection | inv-pool | inv-pool | medium | yes |
| Payments failing, probably the rate limit change from today | pay-timeout | pay-timeout | high | yes |

Run it again with `npm run eval -w @traceline/evals -- --out docs/evals.md`. A full run costs about $1.00.
