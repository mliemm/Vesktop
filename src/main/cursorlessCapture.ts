/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { join } from "path";

import { DesktopCapturerSource, sharedTexture, WebFrameMain } from "electron";
import { IpcEvents } from "shared/IpcEvents";
import { STATIC_DIR } from "shared/paths";
import { isDiscordUrl } from "shared/utils/isDiscordUrl";
import { once } from "shared/utils/once";

import { handle, handleSync } from "./utils/ipcWrappers";

interface CaptureSize {
    width: number;
    height: number;
    fps: number;
}

interface NativeCapture {
    stop(): void;
    configure(width: number, height: number, fps: number): void;
}

interface NativeAddon {
    start(
        window: boolean,
        source: number,
        width: number,
        height: number,
        fps: number,
        onFrame: (...args: [error: string] | [null, Buffer, number, number, number, () => void]) => void
    ): NativeCapture;
}

interface CaptureGrant {
    ticket: string;
    window: boolean;
    source: number;
    expires: number;
}

const grants = new WeakMap<WebFrameMain, CaptureGrant>();
const captures = new WeakMap<WebFrameMain, { ticket: string; native: NativeCapture; stop: () => void }>();
const ticketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let addon: NativeAddon | undefined;

const loadAddon = once(() => {
    if (process.platform !== "darwin") return;
    const [major, minor] = process.getSystemVersion().split(".").map(Number);
    if (!(major > 14 || (major === 14 && minor >= 2))) return;
    try {
        addon = require(join(STATIC_DIR, "dist/mac-screen-capture.node"));
    } catch (error) {
        console.error("Could not load native screen capture:", error);
    }
});

export function grantCursorlessCapture(frame: WebFrameMain | null, source: DesktopCapturerSource, ticket: unknown) {
    loadAddon();
    if (!addon || !frame || frame !== frame.top || !isDiscordUrl(frame.url)) return false;
    if (typeof ticket !== "string" || !ticketPattern.test(ticket)) return false;

    const [type, id] = source.id.split(":");
    if (type !== "window" && type !== "screen") return false;
    const nativeId = type === "screen" ? source.display_id || id : id;
    if (!/^\d+$/.test(nativeId) || Number(nativeId) > 0xffffffff) return false;

    grants.set(frame, {
        ticket,
        window: type === "window",
        source: Number(nativeId),
        expires: performance.now() + 15_000
    });
    return true;
}

function checkSize(value: unknown): CaptureSize {
    if (!value || typeof value !== "object" || !("width" in value) || !("height" in value) || !("fps" in value)) {
        throw new Error("Missing screen capture dimensions");
    }
    const { width, height, fps } = value;
    const isDimension = (n: unknown): n is number =>
        typeof n === "number" && Number.isInteger(n) && n >= 2 && n <= 8192;
    if (
        !isDimension(width) ||
        !isDimension(height) ||
        typeof fps !== "number" ||
        !Number.isInteger(fps) ||
        fps < 1 ||
        fps > 120
    ) {
        throw new Error("Invalid screen capture dimensions or frame rate");
    }
    return { width, height, fps };
}

export function registerCursorlessCaptureHandlers() {
    handleSync(IpcEvents.CAPTURER_SUPPORTS_CURSORLESS, () => {
        loadAddon();
        return addon !== undefined;
    });

    handle(
        IpcEvents.CAPTURER_START_CURSORLESS,
        ({ sender, senderFrame: frame }, ticket: unknown, requestedSize: unknown) => {
            const grant = frame && grants.get(frame);
            if (
                !addon ||
                !frame ||
                !grant ||
                grant.ticket !== ticket ||
                grant.expires <= performance.now() ||
                frame.detached ||
                !isDiscordUrl(frame.url)
            ) {
                throw new Error("No matching cursorless screen share selection");
            }
            const { width, height, fps } = checkSize(requestedSize);
            const captureFrame = frame;
            grants.delete(captureFrame);
            if (captures.has(captureFrame)) throw new Error("A cursorless screen share is already running");

            let stopped = false;
            let sending = false;
            let outstanding = 0;
            const fail = (reason: unknown) => {
                if (stopped) return;
                stop();
                if (!captureFrame.detached) {
                    captureFrame.send(IpcEvents.CAPTURER_CURSORLESS_ENDED, grant.ticket, String(reason));
                }
            };
            const native = addon.start(grant.window, grant.source, width, height, fps, (...args) => {
                const [error, ioSurface, width, height, timestamp, release] = args;
                if (error !== null) return fail(error);
                if (stopped || sending || outstanding >= 4 || captureFrame.detached) {
                    release();
                    if (captureFrame.detached) stop();
                    return;
                }

                let texture: Electron.SharedTextureImported;
                try {
                    texture = sharedTexture.importSharedTexture({
                        textureInfo: {
                            handle: { ioSurface },
                            pixelFormat: "bgra",
                            codedSize: { width, height },
                            timestamp
                        },
                        allReferencesReleased: () => {
                            outstanding--;
                            release();
                        }
                    });
                } catch (error) {
                    release();
                    fail(error);
                    return;
                }
                outstanding++;
                sending = true;
                sharedTexture
                    .sendSharedTexture({ frame: captureFrame, importedSharedTexture: texture }, grant.ticket)
                    .catch(fail)
                    .finally(() => {
                        sending = false;
                        texture.release();
                    });
            });

            function onNavigation(details: { isMainFrame: boolean; isSameDocument: boolean }) {
                if (details.isMainFrame && !details.isSameDocument) stop();
            }

            function stop() {
                if (stopped) return;
                stopped = true;
                captures.delete(captureFrame);
                sender.off("destroyed", stop);
                sender.off("render-process-gone", stop);
                sender.off("did-start-navigation", onNavigation);
                native.stop();
            }

            captures.set(captureFrame, { ticket: grant.ticket, native, stop });
            sender.once("destroyed", stop);
            sender.once("render-process-gone", stop);
            sender.on("did-start-navigation", onNavigation);
        }
    );

    handle(
        IpcEvents.CAPTURER_CONFIGURE_CURSORLESS,
        ({ senderFrame: frame }, ticket: unknown, requestedSize: unknown) => {
            const capture = frame && captures.get(frame);
            if (!capture || capture.ticket !== ticket) throw new Error("The cursorless screen share has ended");
            const { width, height, fps } = checkSize(requestedSize);
            capture.native.configure(width, height, fps);
        }
    );

    handle(IpcEvents.CAPTURER_STOP_CURSORLESS, ({ senderFrame: frame }, ticket: unknown) => {
        const capture = frame && captures.get(frame);
        if (capture && capture.ticket === ticket) capture.stop();
    });
}
