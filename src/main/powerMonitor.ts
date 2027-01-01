/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { powerMonitor } from "electron";
import { IpcEvents } from "shared/IpcEvents";

import { IS_WAYLAND } from "./constants";
import { mainWin } from "./mainWindow";
import { handle, handleSync } from "./utils/ipcWrappers";

// Electron can't read the idle time on Wayland, so Discord has to keep its own timer there
handleSync(IpcEvents.POWER_MONITOR_SUPPORTS_IDLE_TIME, () => !IS_WAYLAND);
handle(IpcEvents.POWER_MONITOR_GET_IDLE_TIME, () => powerMonitor.getSystemIdleTime() * 1000);

export function registerPowerMonitor() {
    const forward = (event: string) => () => {
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(IpcEvents.POWER_MONITOR_EVENT, event);
    };

    // "suspend" is left out on purpose: Discord leaves the voice channel when it fires
    powerMonitor.on("resume", forward("resume"));
    powerMonitor.on("lock-screen", forward("lock-screen"));
    powerMonitor.on("unlock-screen", forward("unlock-screen"));
}
