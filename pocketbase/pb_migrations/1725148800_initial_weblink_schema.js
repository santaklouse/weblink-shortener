/// <reference path="../pb_data/types.d.ts" />

function findCollection(app, name) {
    try {
        return app.findCollectionByNameOrId(name);
    } catch (_) {
        return null;
    }
}

function addMissingFields(collection, fields) {
    for (const field of fields) {
        if (!collection.fields.getByName(field.name)) {
            collection.fields.add(field);
        }
    }
}

function addMissingIndexes(collection, indexes) {
    for (const index of indexes) {
        if (!collection.indexes.includes(index)) {
            collection.indexes.push(index);
        }
    }
}

function optionalText(name, max, options) {
    return new TextField({
        name,
        required: false,
        min: 0,
        max,
        pattern: options?.pattern || "",
        hidden: options?.hidden || false,
    });
}

function createOrUpdateUsers(app) {
    let users = findCollection(app, "users");
    if (!users) {
        users = new Collection({
            name: "users",
            type: "auth",
            listRule: null,
            viewRule: null,
            createRule: null,
            updateRule: null,
            deleteRule: null,
            fields: [optionalText("name", 80)],
            passwordAuth: {
                enabled: true,
                identityFields: ["email"],
            },
        });
    } else {
        addMissingFields(users, [optionalText("name", 80)]);
    }

    const publicBaseUrl = $os.getenv("PUBLIC_BASE_URL").replace(/\/$/, "");
    if (publicBaseUrl) {
        users.verificationTemplate = {
            subject: "Verify your {APP_NAME} email",
            body: `<p>Hello,</p>\n<p>Thank you for creating a {APP_NAME} account.</p>\n<p><a class="btn" href="${publicBaseUrl}/verify-email?token={TOKEN}" target="_blank" rel="noopener">Verify email</a></p>\n<p><i>If you did not create this account, you can ignore this email.</i></p>\n<p>Thanks,<br>{APP_NAME} team</p>`,
        };
        users.resetPasswordTemplate = {
            subject: "Reset your {APP_NAME} password",
            body: `<p>Hello,</p>\n<p>Click the button below to choose a new password.</p>\n<p><a class="btn" href="${publicBaseUrl}/reset-password?token={TOKEN}" target="_blank" rel="noopener">Reset password</a></p>\n<p><i>If you did not request a password reset, you can ignore this email.</i></p>\n<p>Thanks,<br>{APP_NAME} team</p>`,
        };
        users.confirmEmailChangeTemplate = {
            subject: "Confirm your new {APP_NAME} email address",
            body: `<p>Hello,</p>\n<p>Click the button below to confirm your new email address.</p>\n<p><a class="btn" href="${publicBaseUrl}/confirm-email-change?token={TOKEN}" target="_blank" rel="noopener">Confirm new email</a></p>\n<p><i>If you did not request this change, you can ignore this email.</i></p>\n<p>Thanks,<br>{APP_NAME} team</p>`,
        };
    }

    const googleClientId = $os.getenv("GOOGLE_CLIENT_ID");
    const googleClientSecret = $os.getenv("GOOGLE_CLIENT_SECRET");
    if (googleClientId && googleClientSecret) {
        const oauth2 = users.oauth2 || {};
        const providers = [];
        for (const provider of oauth2.providers || []) {
            if (provider.name !== "google") providers.push(provider);
        }
        providers.push({ name: "google", clientId: googleClientId, clientSecret: googleClientSecret });
        oauth2.enabled = true;
        oauth2.mappedFields = { id: "", name: "name", username: "", avatarURL: "" };
        oauth2.providers = providers;
        users.oauth2 = oauth2;
    }

    app.save(users);
    return users;
}

function createOrUpdateLinks(app, users) {
    const indexes = [
        "CREATE UNIQUE INDEX `idx_short_links_slug` ON `short_links` (`slug` COLLATE NOCASE)",
        "CREATE INDEX `idx_short_links_owner` ON `short_links` (`owner`)",
        "CREATE UNIQUE INDEX `idx_short_links_stats_token` ON `short_links` (`statsToken`)",
    ];
    const fields = [
        new URLField({ name: "url", required: true, presentable: true }),
        new TextField({ name: "slug", required: true, presentable: true, min: 4, max: 32, pattern: "^[a-z0-9_-]+$" }),
        new NumberField({ name: "clicks", required: false, min: 0, onlyInt: true }),
        new BoolField({ name: "active", required: false }),
        new RelationField({ name: "owner", required: false, collectionId: users.id, cascadeDelete: true, minSelect: 0, maxSelect: 1 }),
        new TextField({ name: "statsToken", required: true, hidden: true, min: 43, max: 43, pattern: "^[A-Za-z0-9_-]+$" }),
        new BoolField({ name: "statsPublic", required: false }),
        new DateField({ name: "expiresAt", required: false }),
        new AutodateField({ name: "created", onCreate: true, onUpdate: false }),
        new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
    ];
    let links = findCollection(app, "short_links");
    if (!links) {
        links = new Collection({ name: "short_links", type: "base", listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, fields, indexes });
    } else {
        addMissingFields(links, fields);
        addMissingIndexes(links, indexes);
    }
    app.save(links);
    return links;
}

function createOrUpdateClickEvents(app, links) {
    const indexes = [
        "CREATE INDEX `idx_click_events_link_created` ON `click_events` (`link`, `created`)",
        "CREATE INDEX `idx_click_events_visitor_hash` ON `click_events` (`visitorHash`)",
    ];
    const fields = [
        new RelationField({ name: "link", required: true, collectionId: links.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 }),
        new TextField({ name: "countryCode", required: true, min: 2, max: 2, pattern: "^[A-Z0-9]{2}$" }),
        new URLField({ name: "referrer", required: false, presentable: true }),
        optionalText("referrerHost", 255),
        optionalText("ipAddress", 64, { hidden: true }),
        optionalText("visitorHash", 64, { hidden: true, pattern: "^[a-f0-9]*$" }),
        optionalText("device", 32),
        optionalText("browser", 64),
        optionalText("os", 64),
        optionalText("requestMethod", 16, { pattern: "^[A-Z-]*$" }),
        optionalText("requestProtocol", 16, { pattern: "^[a-z0-9+.-]*$" }),
        optionalText("requestHost", 255),
        optionalText("requestPath", 2048),
        optionalText("httpVersion", 16, { pattern: "^[0-9.]*$" }),
        new JSONField({ name: "requestHeaders", required: false, maxSize: 32 * 1024 }),
        new AutodateField({ name: "created", onCreate: true, onUpdate: false }),
    ];
    let events = findCollection(app, "click_events");
    if (!events) {
        events = new Collection({ name: "click_events", type: "base", listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, fields, indexes });
    } else {
        addMissingFields(events, fields);
        addMissingIndexes(events, indexes);
    }
    app.save(events);
}

function createOrUpdateTelegramCollections(app, users) {
    const accountFields = [
        new RelationField({ name: "owner", required: true, collectionId: users.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 }),
        new TextField({ name: "telegramUserId", required: true, hidden: true, min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
        new TextField({ name: "chatId", required: true, hidden: true, min: 1, max: 20, pattern: "^[1-9][0-9]*$" }),
        optionalText("username", 32, { pattern: "^[A-Za-z0-9_]*$" }),
        optionalText("firstName", 128),
        new AutodateField({ name: "created", onCreate: true, onUpdate: false }),
        new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
    ];
    const accountIndexes = [
        "CREATE UNIQUE INDEX `idx_telegram_accounts_user` ON `telegram_accounts` (`telegramUserId`)",
        "CREATE UNIQUE INDEX `idx_telegram_accounts_owner` ON `telegram_accounts` (`owner`)",
    ];
    let accounts = findCollection(app, "telegram_accounts");
    if (!accounts) {
        accounts = new Collection({ name: "telegram_accounts", type: "base", listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, fields: accountFields, indexes: accountIndexes });
    } else {
        addMissingFields(accounts, accountFields);
        addMissingIndexes(accounts, accountIndexes);
    }
    app.save(accounts);

    const tokenFields = [
        new RelationField({ name: "owner", required: true, collectionId: users.id, cascadeDelete: true, minSelect: 1, maxSelect: 1 }),
        new TextField({ name: "tokenHash", required: true, hidden: true, min: 64, max: 64, pattern: "^[a-f0-9]{64}$" }),
        new DateField({ name: "expiresAt", required: true }),
        new AutodateField({ name: "created", onCreate: true, onUpdate: false }),
    ];
    const tokenIndexes = [
        "CREATE UNIQUE INDEX `idx_telegram_link_tokens_hash` ON `telegram_link_tokens` (`tokenHash`)",
        "CREATE INDEX `idx_telegram_link_tokens_owner` ON `telegram_link_tokens` (`owner`)",
    ];
    let tokens = findCollection(app, "telegram_link_tokens");
    if (!tokens) {
        tokens = new Collection({ name: "telegram_link_tokens", type: "base", listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null, fields: tokenFields, indexes: tokenIndexes });
    } else {
        addMissingFields(tokens, tokenFields);
        addMissingIndexes(tokens, tokenIndexes);
    }
    app.save(tokens);
}

function configureApplicationSettings(app) {
    const settings = app.settings();
    const publicBaseUrl = $os.getenv("PUBLIC_BASE_URL").replace(/\/$/, "");
    if (publicBaseUrl) settings.meta.appURL = publicBaseUrl;
    settings.meta.appName = "Weblink Shortener";

    const senderName = $os.getenv("MAIL_FROM_NAME");
    const senderAddress = $os.getenv("MAIL_FROM_ADDRESS");
    if (senderName) settings.meta.senderName = senderName;
    if (senderAddress) settings.meta.senderAddress = senderAddress;

    const smtpHost = $os.getenv("SMTP_HOST");
    if (smtpHost) {
        settings.smtp = {
            enabled: true,
            host: smtpHost,
            port: parseInt($os.getenv("SMTP_PORT") || "587", 10),
            username: $os.getenv("SMTP_USERNAME"),
            password: $os.getenv("SMTP_PASSWORD"),
            tls: $os.getenv("SMTP_TLS").toLowerCase() === "true",
            authMethod: $os.getenv("SMTP_AUTH_METHOD"),
            localName: $os.getenv("SMTP_LOCAL_NAME"),
        };
    }
    app.save(settings);
}

migrate((app) => {
    const users = createOrUpdateUsers(app);
    const links = createOrUpdateLinks(app, users);
    createOrUpdateClickEvents(app, links);
    createOrUpdateTelegramCollections(app, users);
    configureApplicationSettings(app);
}, () => null);
