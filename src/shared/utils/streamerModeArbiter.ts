/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Decides when the automatic Streamer Mode toggle may switch it on.
 * Once the user turns it off while OBS (or similar) is running, it stays off until the streaming app has stopped.
 * Turning it off while no streaming app runs is not an override, so the next launch still switches it on.
 */
export function createStreamerModeArbiter() {
    let running = false;
    let userDisabled = false;

    return {
        /** Returns the value to set, or null when the user's choice must be kept. */
        onStreamingApp(isRunning: boolean): boolean | null {
            running = isRunning;
            if (!running) userDisabled = false;
            else if (userDisabled) return null;

            return running;
        },
        /** Feed every STREAMER_MODE_UPDATE here. Changes made by the auto toggle itself are marked isAuto. */
        onUpdate({ isAuto, value }: { isAuto?: boolean; value: boolean }) {
            if (running && !isAuto && !value) userDisabled = true;
        }
    };
}
