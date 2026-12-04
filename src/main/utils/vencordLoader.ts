/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2023 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mkdirSync } from "fs";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "fs/promises";
import { basename, join } from "path";

import { IS_CUSTOM_VENCORD_DIR, VENCORD_FILES_DIR } from "main/vencordFilesDir";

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
        !/[\\/]/.test(name) &&
        typeof browser_download_url === "string" &&
        browser_download_url.length > 0 &&
        FILES_TO_DOWNLOAD.some(file => name.startsWith(file))
    );
}

const currentRelease = join(VENCORD_FILES_DIR, "current");
let activeDownload: Promise<string> | undefined;

export async function getInstalledVencordDir() {
    if (IS_CUSTOM_VENCORD_DIR) return VENCORD_FILES_DIR;

    try {
        const release = await readFile(currentRelease, "utf8");
        if (!/^release-[a-zA-Z0-9]+$/.test(release)) throw new Error("Invalid Vencord release pointer");
        return join(VENCORD_FILES_DIR, release);
    } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
            return VENCORD_FILES_DIR;
        }
        throw error;
    }
}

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
    if (new Set(files.map(asset => asset.name)).size !== files.length)
        throw new Error("Duplicate Vencord release asset");

    mkdirSync(VENCORD_FILES_DIR, { recursive: true });

    if (!IS_CUSTOM_VENCORD_DIR) {
        const dir = await mkdtemp(join(VENCORD_FILES_DIR, "release-"));
        try {
            await downloadAssets(files, dir, "");
            await writeFile(join(dir, "package.json"), "{}");
            const pointer = join(dir, "current.tmp");
            await writeFile(pointer, basename(dir));
            await rename(pointer, currentRelease);
            return dir;
        } catch (error) {
            await rm(dir, { force: true, recursive: true }).catch(console.error);
            throw error;
        }
    }

    await downloadAssets(files, VENCORD_FILES_DIR, ".tmp");
    await finishFileOperations(
        files.map(({ name }) => rename(join(VENCORD_FILES_DIR, name + ".tmp"), join(VENCORD_FILES_DIR, name)))
    );
    await writeFile(join(VENCORD_FILES_DIR, "package.json"), "{}");
    return VENCORD_FILES_DIR;
}

async function downloadAssets(files: ReleaseAsset[], dir: string, suffix: string) {
    await finishFileOperations(
        files.map(({ name, browser_download_url }) =>
            downloadFile(browser_download_url, join(dir, name + suffix), {}, { retryOnNetworkError: true })
        )
    );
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
