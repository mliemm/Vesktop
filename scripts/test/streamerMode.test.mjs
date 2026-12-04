/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createStreamerModeArbiter } from "../../src/shared/utils/streamerModeArbiter.ts";

const EVENTS = ["appStarts", "appStops", "userOn", "userOff"];

// Replays a sequence against the arbiter, wired like rpc.ts: auto dispatches are fed back as isAuto updates
function run(events) {
    const arbiter = createStreamerModeArbiter();
    let enabled = false;
    let appRunning = false;
    let userOverride = false;
    let auto = false;
    const trace = [];

    for (const event of events) {
        auto = false;
        if (event === "appStarts" || event === "appStops") {
            appRunning = event === "appStarts";
            const value = arbiter.onStreamingApp(appRunning);
            auto = value === true;
            if (value !== null) {
                enabled = value;
                arbiter.onUpdate({ isAuto: true, value });
            }
        } else {
            const value = event === "userOn";
            enabled = value;
            arbiter.onUpdate({ value });
            if (!value && appRunning) userOverride = true;
            if (!appRunning) userOverride = false;
        }
        if (event === "appStops") userOverride = false;
        trace.push({ event, enabled, appRunning, userOverride, auto });
    }
    return trace;
}

function* sequences(length) {
    if (length === 0) return yield [];
    for (const rest of sequences(length - 1)) for (const event of EVENTS) yield [...rest, event];
}

test("streamer mode never comes back on by itself after the user turned it off while the app runs", () => {
    for (let length = 1; length <= 8; length++) {
        for (const events of sequences(length)) {
            let overrideBefore = false;
            for (const step of run(events)) {
                // An override made while the app runs blocks every automatic enable until the app stops
                if (overrideBefore) assert.equal(step.auto, false, events.join());
                overrideBefore = step.userOverride;
            }
        }
    }
});

test("stopping the streaming app turns streamer mode off and forgets the user's choice", () => {
    const trace = run(["appStarts", "userOff", "appStops", "appStarts"]);
    assert.deepEqual(
        trace.map(step => step.enabled),
        [true, false, false, true]
    );
});

test("a user turning it on while the app is not running is left alone", () => {
    assert.deepEqual(
        run(["userOn", "userOff", "appStarts"]).map(step => step.enabled),
        [true, false, true]
    );
});
