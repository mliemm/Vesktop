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

const source = readFileSync(new URL("../../src/main/updater.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

function loadUpdater({ disableAutoUpdate = false, hasConfig = true, updateAvailable = true } = {}) {
    const handlers = new Map();
    const listeners = new Map();
    let checkCalls = 0;

    const module = { exports: {} };
    runInNewContext(code, {
        module,
        exports: module.exports,
        __dirname: "/app/dist/js",
        process: { resourcesPath: "/app/Resources" },
        setTimeout,
        require(name) {
            switch (name) {
                case "fs":
                    return { existsSync: path => hasConfig && path === "/app/Resources/app-update.yml" };
                case "path":
                    return { join: (...parts) => parts.join("/") };
                case "electron":
                    return { app: { getVersion: () => "1.7.3" }, BrowserWindow: class {}, ipcMain: {} };
                case "electron-updater":
                    return {
                        autoUpdater: {
                            on(event, fn) {
                                listeners.set(event, fn);
                            },
                            async checkForUpdates() {
                                checkCalls++;
                                return {
                                    isUpdateAvailable: updateAvailable,
                                    updateInfo: { version: "1.7.4" }
                                };
                            }
                        }
                    };
                case "shared/IpcEvents":
                    return {
                        IpcEvents: {
                            UPDATER_IS_OUTDATED: "VCD_UPDATER_IS_OUTDATED",
                            UPDATER_OPEN: "VCD_UPDATER_OPEN"
                        },
                        UpdaterIpcEvents: {}
                    };
                case "shared/utils/millis":
                    return { Millis: { DAY: 86_400_000 } };
                case "./constants":
                    return { PORTABLE: false };
                case "./settings":
                    return { Settings: { store: { disableAutoUpdate } }, State: { store: {} } };
                case "./utils/ipcWrappers":
                    return {
                        handle(event, fn) {
                            handlers.set(event, fn);
                        }
                    };
                case "./utils/makeLinksOpenExternally":
                    return { makeLinksOpenExternally() {} };
                case "./utils/showWindow":
                    return { showWindow() {} };
                case "./vesktopStatic":
                    return { loadView() {} };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });

    return { handlers, listeners, getCheckCalls: () => checkCalls };
}

test("updater skips update checks when disableAutoUpdate is enabled", async () => {
    const updater = loadUpdater({ disableAutoUpdate: true, hasConfig: true });
    assert.equal(updater.getCheckCalls(), 0);
    assert.equal(await updater.handlers.get("VCD_UPDATER_IS_OUTDATED")(), false);
    await updater.handlers.get("VCD_UPDATER_OPEN")();
    assert.equal(updater.getCheckCalls(), 0);
});

test("updater skips update checks when app-update.yml is absent", async () => {
    const updater = loadUpdater({ disableAutoUpdate: false, hasConfig: false });
    assert.equal(updater.getCheckCalls(), 0);
    assert.equal(await updater.handlers.get("VCD_UPDATER_IS_OUTDATED")(), false);
    await updater.handlers.get("VCD_UPDATER_OPEN")();
    assert.equal(updater.getCheckCalls(), 0);
});

test("updater checks for updates when enabled and app-update.yml is present", async () => {
    const updater = loadUpdater({ disableAutoUpdate: false, hasConfig: true, updateAvailable: true });
    assert.equal(updater.getCheckCalls(), 1);
    assert.equal(await updater.handlers.get("VCD_UPDATER_IS_OUTDATED")(), true);
});
