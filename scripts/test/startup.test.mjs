/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../src/preload/index.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

async function start({ protocol = "https:", readyState = "complete", childElementCount, signal, message, noise }) {
    const reported = [];
    const exposed = [];
    const timers = [];
    const window = new EventTarget();
    window.top = window;
    window.setTimeout = callback => timers.push(callback);
    window.clearTimeout = () => {};
    const document = Object.assign(new EventTarget(), {
        readyState,
        getElementById: () => (childElementCount === undefined ? null : { childElementCount })
    });
    const context = createContext({
        document,
        window,
        location: { protocol, href: `${protocol}//discord.com/channels/@me` },
        process: {},
        console: { error() {} },
        require(name) {
            switch (name) {
                case "electron/renderer":
                    return {
                        contextBridge: { exposeInMainWorld: name => exposed.push(name) },
                        ipcRenderer: {
                            sendSync: event => (event === "GET_VENCORD_RENDERER_SCRIPT" ? "window.Vencord = {};" : ""),
                            invoke: (event, details) => reported.push([event, details])
                        },
                        webFrame: { executeJavaScript: async script => runInContext(script, context) }
                    };
                case "shared/utils/isDiscordUrl":
                    return { isDiscordUrl: url => typeof url === "string" && url.startsWith("https://discord.com/") };
                case "../shared/IpcEvents":
                    return { IpcEvents: new Proxy({}, { get: (_, name) => name }) };
                case "./VesktopNative":
                    return { VesktopNative: {} };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });
    runInContext(code, context);
    if (signal) {
        const error = runInContext(`new Error(${JSON.stringify(message)})`, context);
        error.stack = `Error: ${message}\n    at init (file:///VencordDesktopRenderer:1:1)`;
        window.dispatchEvent(Object.assign(new Event(signal), { error, message, filename: "", reason: error }));
    }
    if (noise) window.dispatchEvent(Object.assign(new Event("error"), { message: noise, filename: "bundle.js" }));
    if (readyState !== "complete") {
        document.dispatchEvent(new Event("DOMContentLoaded"));
        window.dispatchEvent(new Event("load"));
    }
    for (const callback of timers) callback();
    await setImmediate();
    return { exposed, reported };
}

test("startup errors are reported only when Discord has an empty app mount and a relevant error", async () => {
    const benign = [
        "Sentry successfully disabled",
        "ResizeObserver loop completed with undelivered notifications.",
        "ResizeObserver loop limit exceeded"
    ];
    for (const readyState of ["loading", "interactive", "complete"]) {
        for (const childElementCount of [undefined, 0, 1, 4]) {
            for (const signal of [undefined, "error", "unhandledrejection"]) {
                for (const message of ["first error", ...benign]) {
                    const { exposed, reported } = await start({
                        readyState,
                        childElementCount,
                        signal,
                        message,
                        noise: benign[0]
                    });
                    assert.deepEqual(exposed, ["VesktopNative"]);
                    assert.deepEqual(
                        reported,
                        childElementCount === 0 && signal && message === "first error"
                            ? [["RENDERER_STARTUP_ERROR", "Error: first error"]]
                            : []
                    );
                }
            }
        }
    }
});

test("Chromium error pages leave the preload bridge and repair dialog alone", async () => {
    for (const protocol of ["chrome-error:", "about:", "file:"]) {
        for (const signal of ["error", "unhandledrejection"]) {
            const result = await start({ protocol, childElementCount: 0, signal, message: "renderer error" });
            assert.deepEqual(result, { exposed: [], reported: [] });
        }
    }
});
