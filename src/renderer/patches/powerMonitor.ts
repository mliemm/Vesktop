/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vesktop contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addPatch } from "./shared";

addPatch({
    patches: [
        // IdleStore: use the system idle time instead of only counting input inside the Vesktop window
        {
            find: "getSystemIdleTimeMs",
            predicate: () => VesktopNative.powerMonitor.supportsIdleTime(),
            group: true,
            replacement: [
                {
                    match: /\i\.isPlatformEmbedded&&\i\.\i\?\.powerMonitor!=null/,
                    replace: "true"
                },
                {
                    match: /\i\.\i\??\.powerMonitor/g,
                    replace: "VesktopNative.powerMonitor"
                }
            ]
        },
        // Gateway: check the connection right after waking up
        {
            find: '"power monitor resumed")}),',
            replacement: {
                match: /\(0,\i\.\i\)\(\)&&\i\.\i\.powerMonitor(?=\.on\("resume")/,
                replace: "VesktopNative.powerMonitor"
            }
        },
        // Voice connection: same as above
        {
            find: "powerMonitorListener;",
            group: true,
            replacement: [
                {
                    match: /\(0,\i\.\i\)\(\)&&\((this\.powerMonitorListener=)\i\.\i\.powerMonitor/,
                    replace: "($1VesktopNative.powerMonitor"
                },
                {
                    match: /\(0,\i\.\i\)\(\)&&(?=this\.powerMonitorListener\?\.\(\))/,
                    replace: ""
                }
            ]
        }
    ]
});
