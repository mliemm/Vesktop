/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

// Use the real hostname list so a change to it is covered here too
const constantsSource = readFileSync(new URL("../../src/main/constants.ts", import.meta.url), "utf8");
const hostnames = JSON.parse(constantsSource.match(/export const DISCORD_HOSTNAMES = (\[[^\]]*\])/)[1]);

const source = readFileSync(new URL("../../src/main/utils/isDiscordUrl.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

const module = { exports: {} };
runInNewContext(code, {
    module,
    exports: module.exports,
    URL,
    require(name) {
        if (name === "main/constants") return { DISCORD_HOSTNAMES: hostnames };
        throw new Error(`Unexpected import ${name}`);
    }
});
const { isDiscordUrl } = module.exports;

test("the check matches an independent protocol and hostname test", () => {
    const protocols = ["https:", "http:", "ftp:", "file:"];
    const candidates = [
        ...hostnames,
        "evil.com",
        "discord.com.evil.com",
        "sub.discord.com",
        "discordapp.com",
        "discord.gg"
    ];

    for (const protocol of protocols) {
        for (const hostname of candidates) {
            for (const path of ["", "/", "/channels/@me", "/a?b=c#d"]) {
                const url = `${protocol}//${hostname}${path}`;
                const expected = protocol === "https:" && hostnames.includes(hostname);
                assert.equal(isDiscordUrl(url), expected, url);
            }
        }
    }
});

test("lookalike hostnames and userinfo tricks are rejected", () => {
    const rejected = [
        undefined,
        "",
        "not a url",
        "javascript:alert(1)",
        "https://discord.com@evil.com",
        "https://evil.com/discord.com",
        "https://discord.com.evil.com/channels/@me",
        "https://evil-discord.com",
        "https://discord.com./channels/@me",
        "https://sub.discord.com/channels/@me"
    ];

    for (const url of rejected) assert.equal(isDiscordUrl(url), false, String(url));
});

test("every Discord hostname is accepted over https", () => {
    for (const hostname of hostnames) {
        assert.equal(isDiscordUrl(`https://${hostname}/channels/@me`), true, hostname);
        assert.equal(isDiscordUrl(`https://${hostname.toUpperCase()}/channels/@me`), true, hostname);
    }
});
