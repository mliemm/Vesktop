/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mkdirSync } from "fs";
import { rename, stat, writeFile } from "fs/promises";
import { join } from "path";

import { VENCORD_FILES_DIR } from "main/vencordFilesDir";

import { USER_AGENT } from "../constants";
import { downloadFile, fetchie } from "./http";

const FILES_TO_DOWNLOAD = [
    "vencordDesktopMain.js",
    "vencordDesktopPreload.js",
    "vencordDesktopRenderer.js",
    "vencordDesktopRenderer.css"
];

interface ReleaseAsset {
    name: string;
    browser_download_url: string;
}

function isVencordAsset(asset: unknown): asset is ReleaseAsset {
    if (typeof asset !== "object" || asset === null || !("name" in asset) || !("browser_download_url" in asset)) {
        return false;
    }
    const { name, browser_download_url } = asset;
    return (
        typeof name === "string" &&
        typeof browser_download_url === "string" &&
        browser_download_url.length > 0 &&
        FILES_TO_DOWNLOAD.some(file => name.startsWith(file))
    );
}

let activeDownload: Promise<void> | undefined;

export function downloadVencordFiles() {
    return (activeDownload ??= installVencord().finally(() => {
        activeDownload = undefined;
    }));
}

async function installVencord() {
    const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "User-Agent": USER_AGENT
    };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

    const response = await fetchie(
        "https://api.github.com/repos/Vendicated/Vencord/releases/latest",
        { headers },
        {
            retryOnNetworkError: true
        }
    );
    const release: unknown = await response.json();
    if (typeof release !== "object" || release === null || !("assets" in release) || !Array.isArray(release.assets)) {
        throw new Error("Vencord release did not contain an asset list");
    }

    const files = release.assets.filter(isVencordAsset);
    const missing = FILES_TO_DOWNLOAD.filter(name => !files.some(asset => asset.name === name));
    if (missing.length) throw new Error(`Vencord release is missing required files: ${missing.join(", ")}`);

    mkdirSync(VENCORD_FILES_DIR, { recursive: true });

    // Stage downloads before replacing any files in the current install.
    await finishFileOperations(
        files.map(({ name, browser_download_url }) =>
            downloadFile(
                browser_download_url,
                join(VENCORD_FILES_DIR, name + ".tmp"),
                {},
                { retryOnNetworkError: true }
            )
        )
    );
    await finishFileOperations(
        files.map(({ name }) => rename(join(VENCORD_FILES_DIR, name + ".tmp"), join(VENCORD_FILES_DIR, name)))
    );
    await writeFile(join(VENCORD_FILES_DIR, "package.json"), "{}");
}

async function finishFileOperations(operations: Promise<void>[]) {
    const results = await Promise.allSettled(operations);
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
}

export async function isValidVencordInstall(dir: string) {
    const files = await Promise.all(
        FILES_TO_DOWNLOAD.map(name =>
            stat(join(dir, name)).then(
                info => info.isFile(),
                () => false
            )
        )
    );
    return files.every(Boolean);
}
