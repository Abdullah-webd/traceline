export interface WorldChange {
  id: string;
  repo: string;
  title: string;
  description: string;
  author: string;
  /** find must appear exactly once; null find creates the file. */
  edits: { path: string; find: string | null; replace: string }[];
}

const c = (
  id: string,
  repo: string,
  author: string,
  title: string,
  description: string,
  edits: WorldChange["edits"],
): WorldChange => ({
  id,
  repo,
  author,
  title,
  description,
  edits,
});
const e = (path: string, find: string | null, replace: string) => ({ path, find, replace });

/** In merge order. Descriptions are what an honest author writes: none of them says "this will break". */
export const changes: WorldChange[] = [
  c(
    "pay-readme",
    "payments-api",
    "Priya Nair",
    "Document local setup",
    "Adds the steps new joiners kept asking about.",
    [
      e(
        "README.md",
        "Owner: Payments team\n",
        "Owner: Payments team\n\n## Local setup\n\nRun `docker compose up` and then `npm run dev`.\n",
      ),
    ],
  ),
  c(
    "pay-token-ttl",
    "payments-api",
    "Daniel Osei",
    "Raise card token cache TTL to cut provider calls",
    "Tokenize calls are 18% of our provider bill. Caching tokens for longer brings that down.",
    [
      e(
        "config/default.yaml",
        "  cacheTtlSeconds: 840   # provider tokens live for 900 seconds",
        "  cacheTtlSeconds: 3600",
      ),
    ],
  ),
  c(
    "pay-simplify-charge",
    "payments-api",
    "Daniel Osei",
    "Simplify chargeCard",
    "The token cache already handles expiry, so the extra branch in chargeCard is dead code.",
    [
      e(
        "src/charge.ts",
        `  try {
    return await provider.charge({ orderId, token, amountCents, currency, idempotencyKey: orderId });
  } catch (error) {
    if (error instanceof PaymentError && error.code === "CARD_TOKEN_EXPIRED") {
      const fresh = await refreshCardToken(cardId);
      return provider.charge({ orderId, token: fresh, amountCents, currency, idempotencyKey: orderId });
    }
    throw error;
  }
`,
        `  return provider.charge({ orderId, token, amountCents, currency, idempotencyKey: orderId });
`,
      ),
      e(
        "src/charge.ts",
        `import { getCardToken, refreshCardToken } from "./tokens";\nimport { PaymentError } from "./errors";\n`,
        `import { getCardToken } from "./tokens";\n`,
      ),
    ],
  ),
  c(
    "pay-timeout",
    "payments-api",
    "Mei Lin",
    "Fail fast when the card provider is slow",
    "Slow provider calls were holding connections. A shorter timeout frees them sooner.",
    [e("config/default.yaml", "  timeoutMs: 8000", "  timeoutMs: 800")],
  ),
  c(
    "pay-webhook-json",
    "payments-api",
    "Mei Lin",
    "Accept parsed webhook bodies",
    "The new router hands us parsed JSON, so verifySignature now takes the object.",
    [
      e(
        "src/webhooks.ts",
        'export function verifySignature(rawBody: Buffer, header: string, secret: string): boolean {\n  const expected = createHmac("sha256", secret).update(rawBody).digest();',
        'export function verifySignature(body: object, header: string, secret: string): boolean {\n  const expected = createHmac("sha256", secret).update(JSON.stringify(body)).digest();',
      ),
    ],
  ),
  c(
    "pay-refund-check",
    "payments-api",
    "Priya Nair",
    "Check refunds against the order total",
    "Uses the order total so partially shipped orders can be refunded.",
    [
      e(
        "src/refunds.ts",
        "  if (amountCents > order.paidCents - order.refundedCents) throw",
        "  if (amountCents > order.totalCents) throw",
      ),
    ],
  ),
  c("pay-log", "payments-api", "Priya Nair", "Log the provider error code", "Makes failed charges easier to search.", [
    e(
      "src/provider.ts",
      "    const { code } = await response.json();\n",
      '    const { code } = await response.json();\n    console.warn(JSON.stringify({ event: "provider_error", path, code, attempt }));\n',
    ),
  ]),
  c(
    "web-promo",
    "checkout-web",
    "Tomas Weber",
    "Tighten promo code validation",
    "Marketing codes are letters and numbers only. Rejects junk before it reaches the API.",
    [e("src/cart/promo.ts", "/^[A-Z0-9-]{4,20}$/i", "/^[A-Z0-9]{4,12}$/")],
  ),
  c(
    "web-discount",
    "checkout-web",
    "Aisha Bello",
    "Round discounts per item",
    "Finance asked for per-item rounding so receipts match the catalogue.",
    [
      e(
        "src/cart/totals.ts",
        "  const gross = line.priceCents * line.quantity;\n  const discount = Math.round((gross * (line.discountPercent ?? 0)) / 100);\n  return gross - discount;",
        "  const unitDiscount = Math.round(line.priceCents * (line.discountPercent ?? 0));\n  return (line.priceCents - unitDiscount) * line.quantity;",
      ),
    ],
  ),
  c(
    "web-submit",
    "checkout-web",
    "Tomas Weber",
    "Let shoppers retry a failed order",
    "A stuck flag blocked retries after an error. Each attempt now gets its own key.",
    [
      e("src/checkout/submit.ts", "let submitting = false;\n\n", ""),
      e("src/checkout/submit.ts", "  if (submitting) return;\n  submitting = true;\n", ""),
      e("src/checkout/submit.ts", '"idempotency-key": cartId }', '"idempotency-key": crypto.randomUUID() }'),
      e(
        "src/checkout/submit.ts",
        "  } finally {\n    submitting = false;\n  }",
        '  } catch (error) {\n    track("order_failed", { cartId });\n    throw error;\n  }',
      ),
    ],
  ),
  c(
    "web-shipping",
    "checkout-web",
    "Aisha Bello",
    "Refresh delivery rates when they change",
    "Rates could go stale if the shopper stayed on the page.",
    [e("src/checkout/ShippingStep.tsx", "  }, [postcode]);", "  }, [postcode, rates]);")],
  ),
  c(
    "web-address-bump",
    "checkout-web",
    "renovate-bot",
    "Update @harborline/address-form to 4.0.0",
    "Automated dependency update. Release notes: postcode is now optional and empty for countries that do not use it.",
    [e("package.json", '"@harborline/address-form": "3.4.1"', '"@harborline/address-form": "4.0.0"')],
  ),
  c(
    "web-money",
    "checkout-web",
    "Tomas Weber",
    "Show prices without trailing zeros",
    "Cleaner price display on product cards.",
    [
      e(
        "src/i18n/money.ts",
        '{ style: "currency", currency }).format(cents / 100)',
        '{ style: "currency", currency, maximumFractionDigits: 0 }).format(cents / 100)',
      ),
    ],
  ),
  c("web-giftwrap", "checkout-web", "Aisha Bello", "Turn off gift wrap after the holidays", "Seasonal option.", [
    e("src/flags.ts", "  giftWrap: true,", "  giftWrap: false,"),
  ]),
  c(
    "inv-pool",
    "inventory-service",
    "Lucas Moreau",
    "Lower database pool size",
    "We are close to the connection limit on the shared cluster.",
    [e("config/default.yaml", "  poolSize: 20", "  poolSize: 2")],
  ),
  c(
    "inv-index",
    "inventory-service",
    "Lucas Moreau",
    "Drop unused reservations index",
    "Index usage stats on staging show no scans on this one, and it slows writes.",
    [e("db/migrations/0042_drop_reservations_sku_idx.sql", null, "DROP INDEX reservations_sku_idx;\n")],
  ),
  c(
    "inv-hold",
    "inventory-service",
    "Hana Sato",
    "Give shoppers longer to pay",
    "Holds stock for longer so slow payers do not lose their items.",
    [e("config/default.yaml", "  holdMinutes: 15", "  holdMinutes: 1500")],
  ),
  c(
    "inv-reserve",
    "inventory-service",
    "Hana Sato",
    "Speed up reservations",
    "Removes a row lock that showed up in the slow query log.",
    [e("src/reserve.ts", "WHERE sku = ${sku} FOR UPDATE`;", "WHERE sku = ${sku}`;")],
  ),
  c(
    "inv-sync",
    "inventory-service",
    "Lucas Moreau",
    "Use the new warehouse stock field",
    "The warehouse API now returns onHand as well as available.",
    [e("src/sync.ts", "${row.available})", "${row.onHand})")],
  ),
  c("inv-comment", "inventory-service", "Hana Sato", "Explain the availability cache", "Comment only.", [
    e(
      "src/availability.ts",
      "export async function availability(",
      "/** Cached for 30 seconds: product pages read this on every view. */\nexport async function availability(",
    ),
  ]),
  c(
    "not-dedupe",
    "notifications",
    "Grace Kim",
    "Acknowledge after processing in batches",
    "Batching acks halves our queue bill.",
    [
      e(
        "src/consumer.ts",
        "    if (await seen(event.id)) return message.ack();\n    await sendOrderEmail(event);\n    await message.ack();",
        "    await sendOrderEmail(event);\n    message.ackLater();",
      ),
      e("src/consumer.ts", 'import { seen } from "./dedupe";\n', ""),
    ],
  ),
  c(
    "not-locale",
    "notifications",
    "Grace Kim",
    "Be strict about email locales",
    "Stops us sending English mail to shoppers who chose another language.",
    [
      e("src/templates.ts", 'const DEFAULT_LOCALE = "en";\n\n', ""),
      e(
        "src/templates.ts",
        "templates[type]?.[locale] ?? templates[type]?.[DEFAULT_LOCALE];",
        "templates[type]?.[locale];",
      ),
    ],
  ),
  c(
    "not-concurrency",
    "notifications",
    "Omar Haddad",
    "Slow the consumer down",
    "The mail provider asked us to send more evenly.",
    [e("config/default.yaml", "  concurrency: 10", "  concurrency: 1")],
  ),
  c(
    "not-from",
    "notifications",
    "Omar Haddad",
    "Send from the new brand domain",
    "Brand refresh: mail now comes from shop.harborline.example.",
    [e("config/default.yaml", "  from: orders@harborline.example", "  from: orders@shop.harborline.example")],
  ),
  c(
    "auth-keys",
    "auth-gateway",
    "Sofia Rossi",
    "Verify sessions with the current key only",
    "Simplifies readSession. The old key is retired after each rotation anyway.",
    [
      e(
        "src/session.ts",
        "  for (const key of [signingKey(), previousSigningKey()]) {\n    if (!key) continue;\n    try {\n      const { payload } = await jwtVerify(cookie, key);\n      return payload;\n    } catch {\n      // Try the previous key: sessions outlive a key rotation.\n    }\n  }\n  return null;",
        "  try {\n    const { payload } = await jwtVerify(cookie, signingKey());\n    return payload;\n  } catch {\n    return null;\n  }",
      ),
      e(
        "src/session.ts",
        'import { signingKey, previousSigningKey } from "./keys";',
        'import { signingKey } from "./keys";',
      ),
    ],
  ),
  c(
    "auth-ratelimit",
    "auth-gateway",
    "Ben Carter",
    "Rate limit by IP address",
    "Bots rotate sessions to get around the limit. Counting per IP closes that hole.",
    [e("config/default.yaml", "  keyBy: session", "  keyBy: ip")],
  ),
  c("auth-cors", "auth-gateway", "Ben Carter", "Clean up CORS origins", "Removes origins we no longer serve.", [
    e(
      "config/default.yaml",
      "    - https://www.harborline.example\n    - https://m.harborline.example",
      "    - https://www.harborline.example",
    ),
  ]),
  c(
    "auth-redirect",
    "auth-gateway",
    "Sofia Rossi",
    "Version the auth callback route",
    "Matches our other versioned routes.",
    [e("src/oauth.ts", 'const REDIRECT_PATH = "/auth/callback";', 'const REDIRECT_PATH = "/v2/auth/callback";')],
  ),
  c("auth-readme", "auth-gateway", "Sofia Rossi", "Add an on-call section to the README", "Links the runbook.", [
    e(
      "README.md",
      "Owner: Platform team\n",
      "Owner: Platform team\n\n## On call\n\nSee the auth-gateway runbook in Confluence.\n",
    ),
  ]),
];
