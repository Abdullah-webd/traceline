/** Source code of a small online shop, as it stood before the changes in changes.ts. */
export const repos: Record<string, { description: string; files: Record<string, string> }> = {
  "payments-api": {
    description: "Charges cards, issues refunds and receives provider webhooks.",
    files: {
      "README.md":
        "# payments-api\n\nCharges cards, issues refunds and receives provider webhooks.\n\nOwner: Payments team\n",
      "config/default.yaml": `service: payments-api
provider:
  baseUrl: https://api.cardprovider.example
  timeoutMs: 8000
  maxRetries: 2
tokens:
  cacheTtlSeconds: 840   # provider tokens live for 900 seconds
refunds:
  maxBatch: 50
`,
      "src/charge.ts": `import { provider } from "./provider";
import { getCardToken, refreshCardToken } from "./tokens";
import { PaymentError } from "./errors";

export async function chargeCard(orderId: string, cardId: string, amountCents: number, currency: string) {
  const token = await getCardToken(cardId);
  try {
    return await provider.charge({ orderId, token, amountCents, currency, idempotencyKey: orderId });
  } catch (error) {
    if (error instanceof PaymentError && error.code === "CARD_TOKEN_EXPIRED") {
      const fresh = await refreshCardToken(cardId);
      return provider.charge({ orderId, token: fresh, amountCents, currency, idempotencyKey: orderId });
    }
    throw error;
  }
}
`,
      "src/tokens.ts": `import { cache } from "./cache";
import { config } from "./config";
import { provider } from "./provider";

export async function getCardToken(cardId: string): Promise<string> {
  const cached = await cache.get(\`card-token:\${cardId}\`);
  if (cached) return cached;
  return refreshCardToken(cardId);
}

export async function refreshCardToken(cardId: string): Promise<string> {
  const token = await provider.tokenize(cardId);
  await cache.set(\`card-token:\${cardId}\`, token, { ttlSeconds: config.tokens.cacheTtlSeconds });
  return token;
}
`,
      "src/provider.ts": `import { config } from "./config";
import { PaymentError } from "./errors";
import { request } from "./http";

async function call(path: string, body: unknown) {
  for (let attempt = 0; ; attempt++) {
    const response = await request(config.provider.baseUrl + path, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: config.provider.timeoutMs,
    });
    if (response.ok) return response.json();
    const { code } = await response.json();
    if (response.status < 500 || attempt >= config.provider.maxRetries) throw new PaymentError(code);
  }
}

export const provider = {
  charge: (input: object) => call("/v2/charges", input),
  refund: (input: object) => call("/v2/refunds", input),
  tokenize: async (cardId: string) => (await call("/v2/tokens", { cardId })).token as string,
};
`,
      "src/webhooks.ts": `import { createHmac, timingSafeEqual } from "node:crypto";
import { markPaid, markRefunded } from "./orders";

export function verifySignature(rawBody: Buffer, header: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function handleWebhook(event: { id: string; type: string; orderId: string }) {
  switch (event.type) {
    case "charge.succeeded":
      return markPaid(event.orderId);
    case "refund.completed":
      return markRefunded(event.orderId);
  }
}
`,
      "src/refunds.ts": `import { db } from "./db";
import { provider } from "./provider";

export async function refundOrder(orderId: string, amountCents: number) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("ORDER_NOT_FOUND");
  if (amountCents > order.paidCents - order.refundedCents) throw new Error("REFUND_EXCEEDS_PAYMENT");
  const refund = await provider.refund({ chargeId: order.chargeId, amountCents });
  await db.order.update({ where: { id: orderId }, data: { refundedCents: { increment: amountCents } } });
  return refund;
}
`,
    },
  },
  "checkout-web": {
    description: "The storefront cart and checkout pages.",
    files: {
      "README.md": "# checkout-web\n\nStorefront cart and checkout.\n\nOwner: Storefront team\n",
      "package.json": `{
  "name": "checkout-web",
  "version": "4.18.0",
  "dependencies": {
    "next": "16.1.0",
    "react": "19.2.0",
    "@harborline/address-form": "3.4.1"
  }
}
`,
      "src/cart/totals.ts": `export interface Line {
  priceCents: number;
  quantity: number;
  discountPercent?: number;
}

export function lineTotal(line: Line): number {
  const gross = line.priceCents * line.quantity;
  const discount = Math.round((gross * (line.discountPercent ?? 0)) / 100);
  return gross - discount;
}

export function cartTotal(lines: Line[], shippingCents: number): number {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0) + shippingCents;
}
`,
      "src/cart/promo.ts": `const PROMO_PATTERN = /^[A-Z0-9-]{4,20}$/i;

export async function applyPromo(cartId: string, input: string) {
  const code = input.trim().toUpperCase();
  if (!PROMO_PATTERN.test(code)) return { ok: false, reason: "INVALID_PROMO_FORMAT" } as const;
  const response = await fetch(\`/api/carts/\${cartId}/promo\`, { method: "POST", body: JSON.stringify({ code }) });
  return response.ok ? ({ ok: true } as const) : ({ ok: false, reason: "PROMO_REJECTED" } as const);
}
`,
      "src/checkout/submit.ts": `import { track } from "../analytics";

let submitting = false;

export async function submitOrder(cartId: string, addressId: string) {
  if (submitting) return;
  submitting = true;
  try {
    const response = await fetch("/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": cartId },
      body: JSON.stringify({ cartId, addressId }),
    });
    if (!response.ok) throw new Error(\`ORDER_SUBMIT_FAILED \${response.status}\`);
    track("order_submitted", { cartId });
    return await response.json();
  } finally {
    submitting = false;
  }
}
`,
      "src/checkout/ShippingStep.tsx": `import { useEffect, useState } from "react";
import { fetchRates, type Rate } from "./rates";

export function ShippingStep({ postcode, onSelect }: { postcode: string; onSelect(rate: Rate): void }) {
  const [rates, setRates] = useState<Rate[]>([]);
  useEffect(() => {
    if (postcode.length < 4) return;
    fetchRates(postcode).then(setRates);
  }, [postcode]);
  return (
    <fieldset>
      <legend>Delivery</legend>
      {rates.map((rate) => (
        <label key={rate.id}>
          <input type="radio" name="rate" onChange={() => onSelect(rate)} />
          {rate.name}
        </label>
      ))}
    </fieldset>
  );
}
`,
      "src/i18n/money.ts": `export function formatMoney(cents: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
}
`,
      "src/flags.ts": `export const flags = {
  expressCheckout: false,
  giftWrap: true,
  newAddressForm: false,
};
`,
    },
  },
  "inventory-service": {
    description: "Stock levels, reservations and warehouse sync.",
    files: {
      "README.md": "# inventory-service\n\nStock levels, reservations and warehouse sync.\n\nOwner: Fulfilment team\n",
      "config/default.yaml": `service: inventory-service
database:
  poolSize: 20
  statementTimeoutMs: 5000
reservations:
  holdMinutes: 15
warehouseSync:
  cron: "*/10 * * * *"
  batchSize: 500
`,
      "db/migrations/0041_reservations.sql": `CREATE TABLE reservations (
  id uuid PRIMARY KEY,
  sku text NOT NULL,
  quantity integer NOT NULL,
  order_id text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX reservations_sku_idx ON reservations (sku);
`,
      "src/reserve.ts": `import { sql } from "./db";
import { config } from "./config";

export async function reserve(orderId: string, sku: string, quantity: number) {
  return sql.begin(async (tx) => {
    const [item] = await tx\`SELECT on_hand FROM stock WHERE sku = \${sku} FOR UPDATE\`;
    if (!item) throw new Error("UNKNOWN_SKU");
    const [held] = await tx\`SELECT coalesce(sum(quantity), 0) AS total FROM reservations WHERE sku = \${sku} AND expires_at > now()\`;
    if (item.on_hand - held.total < quantity) throw new Error("OUT_OF_STOCK");
    await tx\`INSERT INTO reservations (id, sku, quantity, order_id, expires_at)
      VALUES (gen_random_uuid(), \${sku}, \${quantity}, \${orderId}, now() + \${config.reservations.holdMinutes} * interval '1 minute')\`;
  });
}
`,
      "src/sync.ts": `import { config } from "./config";
import { sql } from "./db";
import { warehouse } from "./warehouse";

export async function syncWarehouse() {
  let cursor: string | null = null;
  do {
    const page = await warehouse.listStock({ cursor, limit: config.warehouseSync.batchSize });
    for (const row of page.items) {
      await sql\`INSERT INTO stock (sku, on_hand) VALUES (\${row.sku}, \${row.available})
        ON CONFLICT (sku) DO UPDATE SET on_hand = excluded.on_hand\`;
    }
    cursor = page.nextCursor;
  } while (cursor);
}
`,
      "src/availability.ts": `import { cache } from "./cache";
import { sql } from "./db";

export async function availability(skus: string[]) {
  const cached = await cache.getMany(skus.map((sku) => \`stock:\${sku}\`));
  const missing = skus.filter((_, i) => cached[i] === null);
  if (missing.length > 0) {
    const rows = await sql\`SELECT sku, on_hand FROM stock WHERE sku IN \${sql(missing)}\`;
    for (const row of rows) await cache.set(\`stock:\${row.sku}\`, row.on_hand, { ttlSeconds: 30 });
    return merge(skus, cached, rows);
  }
  return merge(skus, cached, []);
}

function merge(skus: string[], cached: (number | null)[], rows: { sku: string; on_hand: number }[]) {
  const fresh = new Map(rows.map((row) => [row.sku, row.on_hand]));
  return Object.fromEntries(skus.map((sku, i) => [sku, cached[i] ?? fresh.get(sku) ?? 0]));
}
`,
    },
  },
  notifications: {
    description: "Order emails and text messages.",
    files: {
      "README.md": "# notifications\n\nOrder emails and text messages.\n\nOwner: Customer platform team\n",
      "config/default.yaml": `service: notifications
queue:
  name: order-events
  concurrency: 10
  visibilityTimeoutSeconds: 60
email:
  from: orders@harborline.example
  ratePerSecond: 25
`,
      "src/consumer.ts": `import { config } from "./config";
import { queue } from "./queue";
import { sendOrderEmail } from "./email";
import { seen } from "./dedupe";

export function startConsumer() {
  queue.consume(config.queue.name, { concurrency: config.queue.concurrency }, async (message) => {
    const event = JSON.parse(message.body);
    if (await seen(event.id)) return message.ack();
    await sendOrderEmail(event);
    await message.ack();
  });
}
`,
      "src/email.ts": `import { config } from "./config";
import { mailer } from "./mailer";
import { render } from "./templates";

export async function sendOrderEmail(event: { type: string; order: { id: string; email: string; locale: string } }) {
  const { subject, html } = render(event.type, event.order.locale, event.order);
  await mailer.send({ from: config.email.from, to: event.order.email, subject, html });
}
`,
      "src/templates.ts": `import { templates } from "./templates.generated";

const DEFAULT_LOCALE = "en";

export function render(type: string, locale: string, data: object) {
  const template = templates[type]?.[locale] ?? templates[type]?.[DEFAULT_LOCALE];
  if (!template) throw new Error(\`TEMPLATE_NOT_FOUND \${type}\`);
  return { subject: template.subject(data), html: template.html(data) };
}
`,
      "src/dedupe.ts": `import { cache } from "./cache";

/** True when this event was handled in the last day. */
export async function seen(eventId: string): Promise<boolean> {
  const first = await cache.setIfAbsent(\`event:\${eventId}\`, "1", { ttlSeconds: 86_400 });
  return !first;
}
`,
    },
  },
  "auth-gateway": {
    description: "Sign-in, sessions and rate limiting in front of every API.",
    files: {
      "README.md":
        "# auth-gateway\n\nSign-in, sessions and rate limiting in front of every API.\n\nOwner: Platform team\n",
      "config/default.yaml": `service: auth-gateway
session:
  ttlMinutes: 720
  cookieDomain: .harborline.example
rateLimit:
  requestsPerMinute: 600
  keyBy: session
cors:
  allowedOrigins:
    - https://www.harborline.example
    - https://m.harborline.example
`,
      "src/session.ts": `import { jwtVerify, SignJWT } from "jose";
import { config } from "./config";
import { signingKey, previousSigningKey } from "./keys";

export async function readSession(cookie: string | undefined) {
  if (!cookie) return null;
  for (const key of [signingKey(), previousSigningKey()]) {
    if (!key) continue;
    try {
      const { payload } = await jwtVerify(cookie, key);
      return payload;
    } catch {
      // Try the previous key: sessions outlive a key rotation.
    }
  }
  return null;
}

export function createSession(userId: string) {
  return new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(\`\${config.session.ttlMinutes}m\`)
    .sign(signingKey());
}
`,
      "src/rate-limit.ts": `import { config } from "./config";
import { counter } from "./counter";

export async function rateLimit(request: { ip: string; sessionId: string | null }) {
  const key = config.rateLimit.keyBy === "session" ? (request.sessionId ?? request.ip) : request.ip;
  const used = await counter.increment(\`rl:\${key}\`, { windowSeconds: 60 });
  if (used > config.rateLimit.requestsPerMinute) {
    return { status: 429, body: { code: "RATE_LIMITED" } };
  }
  return null;
}
`,
      "src/oauth.ts": `import { config } from "./config";

const REDIRECT_PATH = "/auth/callback";

export function authorizeUrl(state: string, origin: string) {
  const url = new URL("https://accounts.identity.example/authorize");
  url.searchParams.set("client_id", config.oauth.clientId);
  url.searchParams.set("redirect_uri", origin + REDIRECT_PATH);
  url.searchParams.set("state", state);
  url.searchParams.set("scope", "openid email profile");
  return url.toString();
}
`,
    },
  },
};
