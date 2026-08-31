import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import { createApp } from "../src/app.js";
import { createTelegramBotServer } from "../src/telegram-webapp.js";

const botToken = "1234567890:telegram-bot-token-used-only-for-tests";
const internalSecret = "telegram-login-internal-secret-with-32-characters";
const ownerId = "user12345678901";
const telegramUserId = "123456789";

function signedLoginQuery() {
    const values = {
        id: telegramUserId,
        first_name: "Person",
        username: "person_name",
        auth_date: String(Math.floor(Date.now() / 1_000)),
    };
    const dataCheckString = Object.entries(values)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, value]) => `${key}=${value}`)
        .join("\n");
    const secretKey = createHash("sha256").update(botToken).digest();
    values.hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    return new URLSearchParams(values).toString();
}

test("signs in a connected account through Telegram without exposing PocketBase", async (context) => {
    const validator = createTelegramBotServer({
        botToken,
        internalSecret,
        maxAgeSeconds: 300,
        loginMaxAgeSeconds: 300,
    });
    validator.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        validator.once("listening", resolve);
        validator.once("error", reject);
    });
    context.after(() => new Promise((resolve) => validator.close(resolve)));
    const validatorAddress = validator.address();

    const user = {
        id: ownerId,
        email: "person@example.com",
        name: "Person",
        verified: true,
    };
    const binding = {
        id: "binding12345678",
        owner: ownerId,
        telegramUserId,
        username: "person_name",
        firstName: "Person",
    };
    const client = {
        filter() {
            return "filtered";
        },
        collection(name) {
            if (name === "telegram_accounts") {
                return {
                    async getFirstListItem() {
                        return binding;
                    },
                };
            }
            if (name === "users") {
                return {
                    async getOne(id) {
                        assert.equal(id, ownerId);
                        return user;
                    },
                };
            }
            throw new Error(`Unexpected collection: ${name}`);
        },
    };
    const config = {
        nodeEnv: "test",
        trustProxy: false,
        staticCache: false,
        rateLimitMax: 100,
        sessionCookieName: "weblink_session",
        sessionMaxAgeMs: 7 * 24 * 60 * 60 * 1_000,
        anonymousLinkTtlMs: 24 * 60 * 60 * 1_000,
        publicBaseUrl: "https://short.example",
        analyticsHashSecret: "analytics-secret-with-at-least-32-characters",
        telegramBotUsername: "short_example_bot",
        telegramInternalSecret: internalSecret,
        telegramValidatorUrl: `http://127.0.0.1:${validatorAddress.port}`,
    };
    const app = createApp({
        client,
        config,
        geoIpResolver: { lookupCountry: async () => "XX" },
        logger: { error() {}, warn() {} },
        userClientFactory() {
            throw new Error("PocketBase user authentication must not be used for Telegram sessions");
        },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    context.after(() => new Promise((resolve) => server.close(resolve)));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const callback = await fetch(
        `${baseUrl}/api/auth/telegram/callback?${signedLoginQuery()}`,
        { redirect: "manual" },
    );
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get("location"), "/?auth=telegram-success");
    const sessionCookie = callback.headers.getSetCookie()[0].split(";", 1)[0];
    assert.match(sessionCookie, /^weblink_session=tgs1\./);

    const session = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookie },
    });
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), {
        user: {
            id: ownerId,
            email: "person@example.com",
            name: "Person",
        },
    });
});
