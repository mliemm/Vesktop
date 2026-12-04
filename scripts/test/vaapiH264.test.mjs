/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../src/renderer/workers/vaapiH264.js", import.meta.url), "utf8");
const worker = new EventTarget();
worker.importScripts = () => {};
worker.webpackChunkdiscord_app = [];
const fixKeyframeHeaders = runInNewContext(`${source}\nfixKeyframeHeaders`, {
    self: worker,
    workerUrl: "https://discord.com/worker.js",
    TransformStream
});

function nalu(type, prefixSize, payload = []) {
    return [...Array(prefixSize - 1).fill(0), 1, 0x60 | type, ...payload, 0x80];
}

function makeFrame(bytes, type = "key", mimeType = "video/H264") {
    return { type, getMetadata: () => ({ mimeType }), data: Uint8Array.from(bytes).buffer };
}

test("the sender transform moves SPS and PPS before the IDR and forwards the same frame", async () => {
    const nalus = [nalu(5, 3), nalu(7, 4), nalu(8, 3)];
    const frame = makeFrame(nalus.flat());
    const sender = {
        options: { vesktopVideoSender: true },
        readable: new ReadableStream({
            start(controller) {
                controller.enqueue(frame);
                controller.close();
            }
        })
    };
    worker.dispatchEvent(Object.assign(new Event("rtctransform"), { transformer: sender }));
    const reader = sender.readable.getReader();
    assert.equal((await reader.read()).value, frame);
    assert.deepEqual([...new Uint8Array(frame.data)], [...nalus[1], ...nalus[2], ...nalus[0]]);
    assert.equal((await reader.read()).done, true);
});

test("the transform rewrites exactly the affected NAL order across start codes, payloads and codecs", () => {
    const types = [1, 5, 6, 7, 8, 9];
    for (const idrType of types) {
        for (const spsType of types) {
            for (const ppsType of types) {
                for (let mask = 0; mask < 8; mask++) {
                    const nalus = [idrType, spsType, ppsType].map((type, index) =>
                        nalu(type, 3 + ((mask >> index) & 1), [0, 0, 3, 1, 1, 0, 2, 1])
                    );
                    const bytes = nalus.flat();
                    for (const [type, mimeType] of [
                        ["key", "video/H264"],
                        ["delta", "video/H264"],
                        ["key", "video/VP9"]
                    ]) {
                        const frame = makeFrame(bytes, type, mimeType);
                        const original = frame.data;
                        fixKeyframeHeaders(frame);
                        if (
                            idrType === 5 &&
                            spsType === 7 &&
                            ppsType === 8 &&
                            type === "key" &&
                            mimeType === "video/H264"
                        ) {
                            assert.deepEqual([...new Uint8Array(frame.data)], [...nalus[1], ...nalus[2], ...nalus[0]]);
                            const repaired = frame.data;
                            fixKeyframeHeaders(frame);
                            assert.equal(frame.data, repaired);
                        } else {
                            assert.equal(frame.data, original);
                        }
                    }
                }
            }
        }
    }
});

test("skipping a nonzero byte preserves start codes at each position relative to that byte", () => {
    const idr = nalu(5, 3);
    const sps = nalu(7, 4);
    const pps = nalu(8, 3);
    // These classes cover zero, the delimiter byte and every other byte for the scan.
    const scanBytes = [0, 1, 2, 255];
    for (const a of scanBytes) {
        for (const b of scanBytes) {
            for (const c of scanBytes) {
                for (const d of scanBytes) {
                    const payload = [0x80, a, b, c, d, 0x80];
                    const frame = makeFrame([...idr, ...payload, ...sps, ...pps]);
                    const original = frame.data;
                    if (payload.some((byte, i) => byte === 1 && payload[i - 2] === 0 && payload[i - 1] === 0)) {
                        fixKeyframeHeaders(frame);
                        assert.equal(frame.data, original);
                    } else {
                        fixKeyframeHeaders(frame);
                        assert.deepEqual([...new Uint8Array(frame.data)], [...sps, ...pps, ...idr, ...payload]);
                    }
                }
            }
        }
    }
});

test("missing headers and extra complete NAL units leave frame data intact", () => {
    const ordered = [nalu(5, 3), nalu(7, 3), nalu(8, 3)];
    for (const bytes of [
        [],
        [0, 0, 1],
        ordered.slice(0, 2).flat(),
        [2, ...ordered.flat()],
        [...ordered, nalu(9, 4)].flat(),
        [...ordered, [0, 0, 1]].flat(),
        [...ordered, [0, 0, 0, 1]].flat()
    ]) {
        const frame = makeFrame(bytes);
        const original = frame.data;
        fixKeyframeHeaders(frame);
        assert.equal(frame.data, original);
    }
});
