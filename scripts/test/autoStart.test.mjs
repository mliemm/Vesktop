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

function loadTs(path) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const { code } = transformSync(source, { format: "cjs", loader: "ts" });
    const module = { exports: {} };
    runInNewContext(code, { module, exports: module.exports, require: () => ({}), process, console });
    return module.exports;
}

const { escapeDesktopFileArgument } = loadTs("../../src/main/utils/desktopFileEscape.ts");
const { stripIndent } = loadTs("../../src/shared/utils/text.ts");

const autoStartSource = readFileSync(new URL("../../src/main/autoStart.ts", import.meta.url), "utf8");
const { code: autoStartCode } = transformSync(autoStartSource, { format: "cjs", loader: "ts" });

function fixture({
    platform = "linux",
    isFlatpak = false,
    isPackaged = true,
    appImage,
    argv = [],
    autoStartMinimized = false,
    loginItem = {},
    requestBackground = () => true
} = {}) {
    const files = new Map();
    const events = [];
    const state = { store: {} };
    const module = { exports: {} };

    runInNewContext(autoStartCode, {
        module,
        exports: module.exports,
        process: {
            platform,
            env: { APPIMAGE: appImage, HOME: "/home/u" },
            execPath: "/opt/vesktop/vesktop",
            argv: ["/opt/vesktop/vesktop", ...argv]
        },
        require(name) {
            switch (name) {
                case "fs":
                    return {
                        existsSync: path => files.has(path),
                        mkdirSync() {},
                        rmSync() {},
                        writeFileSync: (path, contents) => files.set(path, contents)
                    };
                case "path":
                    return { join: (...parts) => parts.join("/") };
                case "electron":
                    return {
                        app: {
                            isPackaged,
                            getLoginItemSettings: () => loginItem,
                            setLoginItemSettings: settings => events.push(["setLoginItem", settings])
                        }
                    };
                case "shared/utils/text":
                    return { stripIndent };
                case "./constants":
                    return { IS_FLATPAK: isFlatpak };
                case "./dbus":
                    return {
                        requestBackground: (...args) => {
                            events.push(["requestBackground", ...args]);
                            return requestBackground(...args);
                        }
                    };
                case "./settings":
                    return { Settings: { store: { autoStartMinimized }, addChangeListener() {} }, State: state };
                case "./utils/desktopFileEscape":
                    return { escapeDesktopFileArgument };
                default:
                    throw new Error(`Unexpected import ${name}`);
            }
        }
    });

    return { files, events, state, ...module.exports };
}

function execLine(files) {
    const desktop = files.get("/home/u/.config/autostart/vesktop.desktop");
    assert.ok(desktop, "the desktop entry was written");
    return desktop.match(/^Exec=(.*)$/m)[1];
}

test("the autostart entry runs the AppImage itself and drops launch-changing arguments", () => {
    const { files, autoStart } = fixture({
        isPackaged: true,
        appImage: "/tmp/Vesktop App.AppImage",
        argv: ["--start-minimized", "-m", "discord://-/channels/@me", "bar baz"],
        autoStartMinimized: true
    });

    autoStart.enable();

    assert.equal(execLine(files), '"/tmp/Vesktop App.AppImage" "bar baz" --start-minimized');
});

test("no launch-changing argument survives into the autostart entry", () => {
    const pool = [
        "--start-minimized",
        "-m",
        "discord://-/channels/@me",
        "discord://-/",
        "--foo",
        "--enable-features=X"
    ];

    for (let mask = 0; mask < 1 << pool.length; mask++) {
        const argv = pool.filter((_, index) => mask & (1 << index));

        for (const autoStartMinimized of [false, true]) {
            const { files, autoStart } = fixture({
                isPackaged: true,
                appImage: "/tmp/Vesktop.AppImage",
                argv,
                autoStartMinimized
            });
            autoStart.enable();

            const parts = execLine(files).split(" ");
            assert.equal(parts[0], "/tmp/Vesktop.AppImage", argv.join(" "));
            assert.ok(!parts.includes("-m"), argv.join(" "));
            assert.ok(!parts.some(part => part.startsWith("discord://")), argv.join(" "));
            assert.equal(
                parts.filter(part => part === "--start-minimized").length,
                autoStartMinimized ? 1 : 0,
                argv.join(" ")
            );
        }
    }
});

test("the Start With System toggle stays on when Windows reports the executable as launching at login", () => {
    for (const openAtLogin of [false, true]) {
        for (const executableWillLaunchAtLogin of [false, true]) {
            const { autoStart } = fixture({
                platform: "win32",
                loginItem: { openAtLogin, executableWillLaunchAtLogin }
            });
            assert.equal(autoStart.isEnabled(), openAtLogin || executableWillLaunchAtLogin);
        }
    }
});

test("enabling autostart passes --start-minimized only when the setting is on", () => {
    for (const autoStartMinimized of [false, true]) {
        const { events, autoStart } = fixture({ platform: "win32", autoStartMinimized });
        autoStart.enable();
        // the settings object comes from another VM realm, so compare its JSON shape
        assert.equal(
            JSON.stringify(events),
            JSON.stringify([
                ["setLoginItem", { openAtLogin: true, args: autoStartMinimized ? ["--start-minimized"] : [] }]
            ])
        );
    }
});

test("the Flatpak portal records the state only when the background request succeeds", () => {
    for (const success of [false, true]) {
        const { events, state, autoStart } = fixture({ isFlatpak: true, requestBackground: () => success });

        autoStart.enable();
        assert.equal(state.store.linuxAutoStartEnabled, success ? true : undefined);

        autoStart.disable();
        assert.equal(state.store.linuxAutoStartEnabled, success ? false : undefined);
        assert.deepEqual(
            events.map(([name]) => name),
            ["requestBackground", "requestBackground"]
        );
    }
});
