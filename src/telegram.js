import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TELEGRAM_ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const TELEGRAM_USERNAME_PATTERN = /^[A-Za-z0-9_]{0,32}$/;
const POCKETBASE_ID_PATTERN = /^[a-z0-9]{15}$/i;
const TELEGRAM_SESSION_PREFIX = "tgs1";

export function generateTelegramLinkToken() {
  return randomBytes(32).toString("base64url");
}

export function hashTelegramLinkToken(token, secret) {
  if (!LINK_TOKEN_PATTERN.test(token || "")) throw new Error("Invalid Telegram login token");
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("Telegram integration is not configured");
  }
  return createHmac("sha256", secret).update(token).digest("hex");
}

export function buildTelegramDeepLink(username, token) {
  const normalizedUsername = String(username || "").replace(/^@/, "");
  if (!/^(?=.{5,32}$)[A-Za-z][A-Za-z0-9_]*bot$/i.test(normalizedUsername)) {
    throw new Error("Telegram bot username is not configured");
  }
  if (!LINK_TOKEN_PATTERN.test(token || "")) throw new Error("Invalid Telegram login token");
  return `https://t.me/${normalizedUsername}?start=link_${token}`;
}

export function parseTelegramLinkParameter(value) {
  const match = /^link_([A-Za-z0-9_-]{43})$/.exec(String(value || ""));
  return match?.[1] || null;
}

export function normalizeTelegramIdentity(value) {
  const userId = String(value?.userId ?? "");
  const chatId = String(value?.chatId ?? "");
  if (!TELEGRAM_ID_PATTERN.test(userId) || !TELEGRAM_ID_PATTERN.test(chatId)) {
    throw new Error("Invalid Telegram identity");
  }
  if (userId !== chatId) throw new Error("Telegram account linking is allowed only in a private chat");

  const username = typeof value?.username === "string" ? value.username.trim().replace(/^@/, "") : "";
  if (!TELEGRAM_USERNAME_PATTERN.test(username)) throw new Error("Invalid Telegram username");
  const firstName = typeof value?.firstName === "string"
    ? value.firstName.trim().replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 128)
    : "";

  return { userId, chatId, username, firstName };
}

export function createTelegramSessionToken(ownerId, telegramUserId, secret, {
  now = Date.now(),
  maxAgeMs = 7 * 24 * 60 * 60 * 1_000,
} = {}) {
  if (!POCKETBASE_ID_PATTERN.test(ownerId || "")) throw new Error("Invalid account identifier");
  if (!TELEGRAM_ID_PATTERN.test(telegramUserId || "")) throw new Error("Invalid Telegram identity");
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("Telegram integration is not configured");
  }
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) {
    throw new Error("Invalid Telegram session lifetime");
  }

  const issuedAt = Math.floor(now / 1_000);
  const payload = Buffer.from(JSON.stringify({
    sub: ownerId,
    tg: telegramUserId,
    iat: issuedAt,
    exp: issuedAt + Math.ceil(maxAgeMs / 1_000),
  })).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`${TELEGRAM_SESSION_PREFIX}.${payload}`)
    .digest("base64url");
  return `${TELEGRAM_SESSION_PREFIX}.${payload}.${signature}`;
}

export function verifyTelegramSessionToken(token, secret, { now = Date.now() } = {}) {
  if (typeof token !== "string" || token.length > 1_024) {
    throw new Error("Invalid Telegram session");
  }
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("Telegram integration is not configured");
  }

  const [prefix, encodedPayload, signature, extra] = token.split(".");
  if (prefix !== TELEGRAM_SESSION_PREFIX || !encodedPayload || !signature || extra) {
    throw new Error("Invalid Telegram session");
  }
  const expected = createHmac("sha256", secret)
    .update(`${prefix}.${encodedPayload}`)
    .digest("base64url");
  const signatureBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (signatureBytes.length !== expectedBytes.length || !timingSafeEqual(signatureBytes, expectedBytes)) {
    throw new Error("Invalid Telegram session");
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid Telegram session");
  }
  const nowSeconds = Math.floor(now / 1_000);
  if (
    !POCKETBASE_ID_PATTERN.test(payload?.sub || "")
    || !TELEGRAM_ID_PATTERN.test(payload?.tg || "")
    || !Number.isSafeInteger(payload?.iat)
    || !Number.isSafeInteger(payload?.exp)
    || payload.iat > nowSeconds + 30
    || payload.exp <= nowSeconds
    || payload.exp <= payload.iat
  ) {
    throw new Error("Invalid or expired Telegram session");
  }

  return { ownerId: payload.sub, telegramUserId: payload.tg };
}

export function matchesInternalSecret(candidate, expected) {
  if (typeof candidate !== "string" || typeof expected !== "string" || expected.length < 32) {
    return false;
  }
  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes);
}
