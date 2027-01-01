/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../src/main/powerMonitor.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

function fixture({ isWayland = false, destroyed = false, hasWindow = true } = {}) {
    const listeners = {};
    const handlers = {};
    const sent = [];
    const module = { exports: {} };
    const register = (event, cb) => (handlers[event] = cb);
    const modules = {
        electron: { powerMonitor: { on: (event, cb) => (listeners[event] = cb), getSystemIdleTime: () => 42 } },
        "shared/IpcEvents": { IpcEvents: new Proxy({}, { get: (_, key) => key }) },
        "./constants": { IS_WAYLAND: isWayland },
        "./mainWindow": {
            mainWin: hasWindow
                ? { isDestroyed: () => destroyed, webContents: { send: (...args) => sent.push(args) } }
                : undefined
        },
        "./utils/ipcWrappers": { handle: register, handleSync: register }
    };
    runInNewContext(code, { module, require: name => modules[name] });
    module.exports.registerPowerMonitor();
    return { listeners, handlers, sent };
}

test("idle time is reported in milliseconds", () => {
    assert.equal(fixture().handlers.POWER_MONITOR_GET_IDLE_TIME(), 42_000);
});

test("Wayland keeps Discord's own idle timer", () => {
    assert.equal(fixture().handlers.POWER_MONITOR_SUPPORTS_IDLE_TIME(), true);
    assert.equal(fixture({ isWayland: true }).handlers.POWER_MONITOR_SUPPORTS_IDLE_TIME(), false);
});

test("wake and lock events are forwarded, suspend is not", () => {
    const { listeners, sent } = fixture();
    assert.deepEqual(Object.keys(listeners).sort(), ["lock-screen", "resume", "unlock-screen"]);
    for (const [event, fire] of Object.entries(listeners)) {
        fire();
        assert.deepEqual(sent.pop(), ["POWER_MONITOR_EVENT", event]);
    }
});

test("events without a live window are dropped", () => {
    for (const options of [{ destroyed: true }, { hasWindow: false }]) {
        const { listeners, sent } = fixture(options);
        listeners.resume();
        assert.equal(sent.length, 0);
    }
});
