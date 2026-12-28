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

const source = readFileSync(new URL("../../src/main/screenShare.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

async function share(platform, version, id, audio = true, cursorless) {
    const module = { exports: {} };
    const source = { id, name: "Test source", thumbnail: { toDataURL: () => "" } };
    const frame = { url: "https://discord.com", parent: null };
    let requestHandler;
    let grants = 0;
    runInNewContext(code, {
        module,
        process: { platform, getSystemVersion: () => version },
        require(name) {
            switch (name) {
                case "os":
                    return { release: () => version };
                case "electron":
                    return {
                        desktopCapturer: { getSources: async () => [source] },
                        session: {
                            defaultSession: {
                                setDisplayMediaRequestHandler: handler => (requestHandler = handler)
                            }
                        }
                    };
                case "shared/IpcEvents":
                    return { IpcCommands: {}, IpcEvents: {} };
                case "./constants":
                    return { IS_WAYLAND: false };
                case "./cursorlessCapture":
                    return {
                        registerCursorlessCaptureHandlers() {},
                        grantCursorlessCapture(actualFrame, actualSource, ticket) {
                            grants++;
                            assert.equal(actualFrame, frame);
                            assert.equal(actualSource, source);
                            assert.equal(ticket, cursorless.ticket);
                            return cursorless.granted;
                        }
                    };
                case "./ipcCommands":
                    return { sendRendererCommand: async () => ({ id, audio, cursorlessTicket: cursorless?.ticket }) };
                case "./utils/ipcWrappers":
                    return { handle() {} };
                case "shared/utils/isDiscordUrl":
                    return { isDiscordUrl: url => url === "https://discord.com" };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });

    module.exports.registerScreenShareHandler();
    const responses = [];
    await requestHandler({ frame, securityOrigin: "https://discord.com", audioRequested: audio }, streams =>
        responses.push(streams)
    );
    assert.equal(responses.length, 1);
    assert.equal(grants, cursorless ? 1 : 0);
    if (cursorless && !cursorless.granted) {
        assert.equal(responses[0], null);
        return;
    }
    assert.equal(responses[0].video, source);
    return responses[0].audio;
}

test("macOS screen and window audio exclude Vesktop playback where loopback is supported", async () => {
    for (const id of ["screen:0:0", "window:1:0"]) {
        for (const version of ["14.2.0", "14.7.5", "15.0.0", "27.2.1"]) {
            assert.equal(await share("darwin", version, id), "loopbackWithoutChrome", `${id} on macOS ${version}`);
            assert.equal(await share("darwin", version, id, false), undefined);
        }
        for (const version of ["13.7.0", "14.0.0", "14.1.2"]) {
            assert.equal(await share("darwin", version, id), undefined);
        }
    }
});

test("Windows and Linux keep their existing screen share audio selection", async () => {
    assert.equal(await share("win32", "10.0.19045", "screen:0:0"), "loopbackWithoutChrome");
    assert.equal(await share("win32", "10.0.19044", "screen:0:0"), "loopback");
    assert.equal(await share("win32", "10.0.19045", "screen:0:0", false), undefined);
    assert.equal(await share("linux", "6.12.0", "screen:0:0"), undefined);
});

test("cursorless capture is authorized for the selected source or the share is refused", async () => {
    for (const id of ["screen:1:0", "window:1:0"]) {
        for (const audio of [true, false]) {
            const ticket = "1cc0c9a6-554e-4c7a-b120-844373a903c3";
            assert.equal(
                await share("darwin", "14.2.0", id, audio, { ticket, granted: true }),
                audio ? "loopbackWithoutChrome" : undefined
            );
            await share("darwin", "14.2.0", id, audio, { ticket, granted: false });
        }
    }
});
