/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/* global workerUrl */

function fixKeyframeHeaders(frame) {
    if (frame.type !== "key" || frame.getMetadata().mimeType !== "video/H264") {
        return;
    }

    const bytes = new Uint8Array(frame.data);
    // Affected VA-API encoders emit the IDR slice before its SPS and PPS.
    const expectedTypes = [5, 7, 8];
    let matched = 0;
    let sps = 0;
    for (let end = 2; end < bytes.length;) {
        const byte = bytes[end];
        if (byte === 1 && bytes[end - 1] === 0 && bytes[end - 2] === 0) {
            if (end + 1 === bytes.length) return;
            const start = end - (end >= 3 && bytes[end - 3] === 0 ? 3 : 2);
            const type = bytes[end + 1] & 0x1f;
            if (type !== expectedTypes[matched] || (matched === 0 && start !== 0)) return;
            if (matched === 1) sps = start;
            matched++;
        }
        // A nonzero byte cannot be in either zero slot of 00 00 01.
        end += byte === 0 ? 1 : 3;
    }
    if (matched !== expectedTypes.length) return;

    const ordered = new Uint8Array(bytes.length);
    ordered.set(bytes.subarray(sps));
    ordered.set(bytes.subarray(0, sps), bytes.length - sps);
    frame.data = ordered.buffer;
}

self.addEventListener("rtctransform", ({ transformer }) => {
    if (!transformer.options.vesktopVideoSender) {
        return;
    }

    const readable = transformer.readable.pipeThrough(
        new TransformStream({
            transform(frame, controller) {
                fixKeyframeHeaders(frame);
                controller.enqueue(frame);
            }
        })
    );
    Object.defineProperty(transformer, "readable", { value: readable });
});

// The blob worker must resolve Discord's initial chunks and subsequent WASM imports
// relative to the original worker script.
const load = self.importScripts.bind(self);
self.importScripts = (...urls) => load(...urls.map(path => new URL(path, workerUrl).href));
load(workerUrl);
self.webpackChunkdiscord_app.push([
    [],
    {},
    runtime => {
        runtime.b = workerUrl;
        runtime.p = new URL(runtime.p, workerUrl).href;
    }
]);
self.importScripts = load;
