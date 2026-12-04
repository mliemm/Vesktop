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

async function share(platform, version, id, audio = true) {
    const module = { exports: {} };
    const source = { id, name: "Test source", thumbnail: { toDataURL: () => "" } };
    let requestHandler;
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
                case "./ipcCommands":
                    return { sendRendererCommand: async () => ({ id, audio }) };
                case "./utils/ipcWrappers":
                    return { handle() {} };
                case "./utils/isDiscordUrl":
                    return { isDiscordUrl: url => url === "https://discord.com" };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });

    module.exports.registerScreenShareHandler();
    const responses = [];
    await requestHandler({ frame: { top: { url: "https://discord.com" } }, audioRequested: audio }, streams =>
        responses.push(streams)
    );
    assert.equal(responses.length, 1);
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
