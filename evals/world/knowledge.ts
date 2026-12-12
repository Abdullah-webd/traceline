export interface WorldPage {
  id: string;
  title: string;
  kind: "postmortem" | "runbook" | "other";
  body: string;
}

/** Confluence pages. `##` starts a heading, `- ` a list item. */
export const pages: WorldPage[] = [
  {
    id: "pm-token",
    kind: "postmortem",
    title: "Postmortem: expired card tokens declined payments (March)",
    body: `## Summary
Card payments were declined with CARD_TOKEN_EXPIRED for 47 minutes. The card token cache kept tokens for longer than the provider honours them.
## Root cause
Provider tokens live for 900 seconds. cacheTtlSeconds in payments-api had been set to 1800, so refreshCardToken was not called in time.
## Resolution
We set cacheTtlSeconds back to 840 and flushed the card-token keys. Payments recovered within two minutes.
## Follow-up
- Keep cacheTtlSeconds below 900.
- chargeCard must refresh the token once when the provider answers CARD_TOKEN_EXPIRED.`,
  },
  {
    id: "pm-pool",
    kind: "postmortem",
    title: "Postmortem: inventory-service ran out of database connections",
    body: `## Summary
Product pages showed items as unavailable and reservations timed out for 25 minutes during a sale.
## Root cause
The connection pool in inventory-service was too small for the traffic. Requests waited for a connection until they hit statementTimeoutMs.
## Resolution
Raised poolSize to 20 and restarted the service.
## Follow-up
- Alert when the pool has no free connections for one minute.`,
  },
  {
    id: "pm-duplicate-mail",
    kind: "postmortem",
    title: "Postmortem: customers got the same order email many times",
    body: `## Summary
Some shoppers received up to nine copies of their order confirmation.
## Root cause
The order-events queue delivers a message again when it is not acknowledged within visibilityTimeoutSeconds. The consumer had no check for events it had already handled.
## Resolution
Added the seen() check in src/dedupe.ts and acknowledged each message as soon as the email was sent.`,
  },
  {
    id: "rb-payments",
    kind: "runbook",
    title: "Runbook: payments-api",
    body: `## Card payments fail
- Check the provider status page first.
- If the error is CARD_TOKEN_EXPIRED, check cacheTtlSeconds and flush the card-token keys.
- If the error is PROVIDER_TIMEOUT, compare timeoutMs with the provider's p99, which is normally 2 to 3 seconds.
## Webhooks rejected
- The signature covers the exact bytes the provider sent. Any parsing before the check breaks it.`,
  },
  {
    id: "rb-auth",
    kind: "runbook",
    title: "Runbook: auth-gateway",
    body: `## Everyone is signed out
- Signing keys rotate on the 1st and 15th at 12:00 UTC. Sessions signed with the old key must stay valid until they expire, so readSession has to accept the previous key as well.
## Many RATE_LIMITED responses
- Offices and mobile carriers share one IP address between many people. Limits must count sessions, not addresses.
## Sign-in with the identity provider fails
- The callback address must be registered with the identity provider exactly, including the path.`,
  },
  {
    id: "rb-mail",
    kind: "runbook",
    title: "Runbook: notifications",
    body: `## Emails are late
- Check the length of the order-events queue. One worker sends about 4 emails per second.
## Emails go to spam or bounce
- The sending domain needs SPF and DKIM records before we use it.`,
  },
  {
    id: "doc-onboarding",
    kind: "other",
    title: "Engineering onboarding",
    body: `## Welcome
Where to find our services, how we review code and who to ask.
- payments-api: Payments team
- checkout-web: Storefront team
- inventory-service: Fulfilment team
- notifications: Customer platform team
- auth-gateway: Platform team`,
  },
  {
    id: "doc-release",
    kind: "other",
    title: "How we release",
    body: `## Releases
Merging to main deploys to production within ten minutes. Changes that touch checkout need two approvals in December.`,
  },
];
