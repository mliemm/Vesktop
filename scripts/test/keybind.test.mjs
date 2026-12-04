/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { hasGlobalPushToTalk } from "../../src/shared/utils/keybind.ts";

test("an enabled push to talk shortcut counts once the input hook can run", () => {
    for (const action of ["pushToTalk", "pushToTalkPriority"]) {
        const bind = { id: "ptt", action, enabled: true, keys: ["Alt"] };
        assert.equal(hasGlobalPushToTalk({ backend: "hook" }, [bind]), true);
        assert.equal(hasGlobalPushToTalk({ backend: "hook", needsPermission: true }, [bind]), false);
        assert.equal(hasGlobalPushToTalk({ backend: "hook", error: "Failed to start" }, [bind]), false);
        assert.equal(hasGlobalPushToTalk({ backend: "hook" }, [{ ...bind, enabled: false }]), false);
        assert.equal(hasGlobalPushToTalk({ backend: "hook" }, [{ ...bind, keys: [] }]), false);
        assert.equal(hasGlobalPushToTalk({ backend: "hook" }, [{ ...bind, action: "toggleMute" }]), false);
    }
});

test("the shortcut portal counts push to talk after a key is assigned", () => {
    for (const id of ["pushToTalk", "pushToTalkPriority"]) {
        const entry = { id, description: "Push to Talk", trigger: "CapsLock" };
        assert.equal(hasGlobalPushToTalk({ backend: "portal", portalState: "ready", portalShortcuts: [entry] }), true);
        assert.equal(
            hasGlobalPushToTalk({ backend: "portal", portalState: "unavailable", portalShortcuts: [entry] }),
            false
        );
        assert.equal(
            hasGlobalPushToTalk({
                backend: "portal",
                portalState: "ready",
                portalShortcuts: [{ ...entry, trigger: "" }]
            }),
            false
        );
    }
});
