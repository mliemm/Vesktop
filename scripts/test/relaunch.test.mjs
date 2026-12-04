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

const source = readFileSync(new URL("../../src/main/utils/relaunch.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

function fixture({ isPackaged = false, appImage, isDeckGameMode = false, args = [], download = async () => {} } = {}) {
    const events = [];
    const module = { exports: {} };
    runInNewContext(code, {
        module,
        process: { env: { APPIMAGE: appImage }, argv: ["vesktop", ...args] },
        require(name) {
            switch (name) {
                case "electron":
                    return {
                        app: {
                            isPackaged,
                            relaunch(options) {
                                events.push(options ? ["relaunch", options.execPath, ...options.args] : ["relaunch"]);
                            },
                            quit: () => events.push(["quit"]),
                            exit: () => events.push(["exit"])
                        }
                    };
                case "./steamOS":
                    return { isDeckGameMode, showGamePage: async () => events.push(["steam"]) };
                case "./vencordLoader":
                    return { downloadVencordFiles: download };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });
    return { events, ...module.exports };
}

test("relaunch takes the platform route before quitting through Electron", async () => {
    for (const isDeckGameMode of [false, true]) {
        const { events, relaunch } = fixture({ isDeckGameMode });
        await relaunch();
        assert.deepEqual(events, [[isDeckGameMode ? "steam" : "relaunch"], ["quit"]]);
    }
});

test("a packaged AppImage relaunch uses the original file and preserves arguments", async () => {
    for (const appImage of ["/tmp/Vesktop.AppImage", "/tmp/Vesktop App.AppImage"]) {
        for (const args of [[], ["--start-minimized", "discord://-/channels/@me"]]) {
            for (const isPackaged of [false, true]) {
                const { events, relaunch } = fixture({ isPackaged, appImage, args });
                await relaunch();
                assert.deepEqual(
                    events[0],
                    isPackaged ? ["relaunch", appImage, ...args, "--appimage-extract-and-run"] : ["relaunch"]
                );
            }
        }
    }
});

test("repair waits for a successful download before restarting", async () => {
    for (const succeeds of [true, false]) {
        const download = Promise.withResolvers();
        const { events, relaunchAfterRepair } = fixture({ download: () => download.promise });
        const repair = Promise.all([relaunchAfterRepair(), relaunchAfterRepair()]);
        assert.deepEqual(events, []);

        if (succeeds) {
            download.resolve();
            await repair;
            assert.deepEqual(events, [["relaunch"], ["quit"]]);
        } else {
            const error = new Error("Repair failed");
            download.reject(error);
            await assert.rejects(repair, error);
            assert.deepEqual(events, []);
        }
    }
});
