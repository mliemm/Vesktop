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

const source = readFileSync(new URL("../../src/main/utils/showWindow.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { format: "cjs", loader: "ts" });

function show({ minimized, visible, maximized }) {
    const calls = [];
    const module = { exports: {} };

    runInNewContext(code, {
        module,
        exports: module.exports,
        require(name) {
            if (name === "electron") return { BrowserWindow: class {} };
            throw new Error(`Unexpected import ${name}`);
        }
    });

    module.exports.showWindow({
        isMinimized: () => minimized,
        isVisible: () => visible,
        isMaximized: () => maximized,
        restore: () => calls.push("restore"),
        show: () => calls.push("show"),
        focus: () => calls.push("focus"),
        maximize: () => calls.push("maximize"),
        unmaximize: () => calls.push("unmaximize")
    });

    return calls;
}

test("showing a window restores it first and never changes its maximized state", () => {
    for (const minimized of [false, true]) {
        for (const visible of [false, true]) {
            for (const maximized of [false, true]) {
                const calls = show({ minimized, visible, maximized });

                assert.equal(calls.filter(call => call === "show").length, 1);
                assert.equal(calls.filter(call => call === "restore").length, minimized ? 1 : 0);
                assert.ok(!calls.includes("maximize") && !calls.includes("unmaximize"));
                assert.deepEqual(calls, minimized ? ["restore", "show"] : ["show"]);
            }
        }
    }
});
