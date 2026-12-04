/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isMac } from "./utils";

declare const MediaStreamTrackGenerator: {
    new (options: { kind: "video" }): MediaStreamTrack & { writable: WritableStream<VideoFrame> };
};

export function supportsCursorlessCapture() {
    return isMac && typeof MediaStreamTrackGenerator === "function" && VesktopNative.capturer.supportsCursorless();
}

const configureTrack = new WeakMap<MediaStreamTrack, (resolution: number, fps: number) => Promise<void>>();

export function configureCursorlessTrack(track: MediaStreamTrack, resolution: number, fps: number) {
    return configureTrack.get(track)?.(resolution, fps);
}

export async function replaceCursorlessVideo(
    stream: MediaStream,
    original: MediaStreamTrack,
    source: MediaTrackSettings,
    ticket: string,
    resolution: number,
    fps: number
) {
    const video = new MediaStreamTrackGenerator({ kind: "video" });
    video.contentHint = original.contentHint;
    const writer = video.writable.getWriter();
    const firstFrame = Promise.withResolvers<void>();
    const native = VesktopNative.capturer;
    const fallback = original.getSettings();
    const sourceWidth = source.width ?? fallback.width ?? 1280;
    const sourceHeight = source.height ?? fallback.height ?? 720;
    const nativeStop = video.stop.bind(video);
    let stopped = false;
    let writing = false;
    let started = false;

    function size(resolution: number, fps: number) {
        const scale = Math.min(
            1,
            8192 / sourceWidth,
            8192 / sourceHeight,
            resolution ? Math.min(Math.round((resolution * 16) / 9) / sourceWidth, resolution / sourceHeight) : 1
        );
        return {
            width: Math.max(2, Math.floor((sourceWidth * scale) / 2) * 2),
            height: Math.max(2, Math.floor((sourceHeight * scale) / 2) * 2),
            fps
        };
    }

    function stop() {
        if (stopped) return;
        stopped = true;
        window.removeEventListener("message", onMessage);
        configureTrack.delete(video);
        void native.stopCursorless(ticket).catch(() => {});
        void writer.abort().catch(() => {});
        nativeStop();
    }

    function fail(reason: unknown) {
        if (stopped) return;
        stop();
        if (!started) firstFrame.reject(reason);
        else {
            for (const track of stream.getAudioTracks()) track.stop();
            video.dispatchEvent(new Event("ended"));
        }
    }

    function onMessage({ source, origin, data }: MessageEvent) {
        if (source !== window || origin !== location.origin || data?.ticket !== ticket) return;
        if (data.type === "vesktop-cursorless-ended") {
            fail(new Error(data.reason));
            return;
        }
        if (data.type !== "vesktop-cursorless-frame" || !(data.frame instanceof VideoFrame)) return;
        const frame: VideoFrame = data.frame;
        if (stopped || writing) {
            frame.close();
            return;
        }
        writing = true;
        writer
            .write(frame)
            .then(firstFrame.resolve, fail)
            .finally(() => {
                writing = false;
                frame.close();
            });
    }

    video.stop = stop;
    video.addEventListener("ended", stop, { once: true });
    window.addEventListener("message", onMessage);
    const timeout = window.setTimeout(() => fail(new Error("Cursorless screen capture did not start")), 8000);
    try {
        await Promise.all([firstFrame.promise, native.startCursorless(ticket, size(resolution, fps))]);
        started = true;
        configureTrack.set(video, (resolution, fps) => native.configureCursorless(ticket, size(resolution, fps)));
        stream.addTrack(video);
        stream.removeTrack(original);
        original.stop();
    } catch (error) {
        stop();
        for (const track of stream.getTracks()) track.stop();
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}
