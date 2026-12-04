/*
 * Vesktop, a desktop app aiming to give you a snappier Discord Experience
 * Copyright (c) 2026 Vendicated and Vencord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { buildSync } from "esbuild";

const required = [
    "vencordDesktopMain.js",
    "vencordDesktopPreload.js",
    "vencordDesktopRenderer.js",
    "vencordDesktopRenderer.css"
];
const {
    outputFiles: [bundle]
} = buildSync({
    entryPoints: [fileURLToPath(new URL("../../src/main/utils/vencordLoader.ts", import.meta.url))],
    bundle: true,
    external: ["main/vencordFilesDir", "../constants"],
    platform: "node",
    write: false
});
const require = createRequire(import.meta.url);

async function fixture(t, assetNames, { installed = [], failing, releaseBody, replaceFile = rename } = {}) {
    const dir = await mkdtemp(join(tmpdir(), "vesktop-vencord-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await Promise.all(installed.map(name => writeFile(join(dir, name), `old ${name}`)));

    const assets = assetNames.map(name => ({ name, browser_download_url: `https://assets.example/${name}` }));
    const downloads = [];
    const releaseRequests = [];
    const module = { exports: {} };
    runInNewContext(bundle.text, {
        module,
        process: { env: {} },
        require(name) {
            if (name === "main/vencordFilesDir") return { VENCORD_FILES_DIR: dir };
            if (name === "../constants") return { USER_AGENT: "Vesktop test" };
            if (name === "fs/promises") return { ...require(name), rename: replaceFile };
            return require(name);
        },
        fetch: async url => {
            if (url === "https://api.github.com/repos/Vendicated/Vencord/releases/latest") {
                releaseRequests.push(url);
                return Response.json(releaseBody === undefined ? { assets } : releaseBody);
            }

            const asset = assets.find(asset => asset.browser_download_url === url);
            assert.ok(asset, `Unexpected download: ${url}`);
            downloads.push(asset.name);
            return asset.name === failing ? new Response(null, { status: 500 }) : new Response(`new ${asset.name}`);
        }
    });

    return { dir, downloads, releaseRequests, ...module.exports };
}

test("every incomplete release rejects before modifying a fresh or existing install", async t => {
    const optional = required.map(name => `${name}.map`);
    for (let mask = 0; mask < (1 << required.length) - 1; mask++) {
        const release = required.filter((_, index) => mask & (1 << index));
        for (const installed of [[], required]) {
            const { dir, downloads, downloadVencordFiles, isValidVencordInstall } = await fixture(
                t,
                [...release, ...optional],
                { installed }
            );
            const missing = required.filter(name => !release.includes(name));
            await assert.rejects(downloadVencordFiles(), error => missing.every(name => error.message.includes(name)));
            assert.deepEqual(downloads, []);
            assert.deepEqual((await readdir(dir)).sort(), installed.toSorted());
            for (const name of installed) assert.equal(await readFile(join(dir, name), "utf8"), `old ${name}`);
            assert.equal(await isValidVencordInstall(dir), installed.length === required.length);
        }
    }
});

test("a complete release installs its desktop files and optional assets", async t => {
    const optional = ["vencordDesktopMain.js.LEGAL.txt", "vencordDesktopRenderer.js.map"];
    const { dir, downloads, downloadVencordFiles, isValidVencordInstall } = await fixture(t, [
        ...optional,
        ...required.toReversed(),
        "vencord.user.js"
    ]);
    await downloadVencordFiles();
    assert.equal(await isValidVencordInstall(dir), true);
    assert.deepEqual(downloads.toSorted(), [...required, ...optional].toSorted());
    assert.deepEqual((await readdir(dir)).sort(), [...required, ...optional, "package.json"].toSorted());
    for (const name of [...required, ...optional]) assert.equal(await readFile(join(dir, name), "utf8"), `new ${name}`);
});

test("malformed manifests and asset records leave the install untouched", async t => {
    const releases = [
        null,
        [],
        "release",
        {},
        { assets: {} },
        { assets: ["vencordDesktopMain.js", -1, 1.5, [], null] },
        { assets: required.map(name => ({ name, browser_download_url: [] })) },
        { assets: required.map(name => ({ name, browser_download_url: "" })) }
    ];
    for (const releaseBody of releases) {
        const { dir, downloads, downloadVencordFiles } = await fixture(t, [], { releaseBody });
        await assert.rejects(downloadVencordFiles(), /asset list|missing required files/);
        assert.deepEqual(downloads, []);
        assert.deepEqual(await readdir(dir), []);
    }
});

test("a failed download preserves the current install regardless of which required asset fails", async t => {
    for (const failing of required) {
        const { dir, downloadVencordFiles } = await fixture(t, required, { failing, installed: required });
        await assert.rejects(downloadVencordFiles(), /500/);
        for (const name of required) assert.equal(await readFile(join(dir, name), "utf8"), `old ${name}`);
    }
});

test("overlapping repairs share a download and a later attempt can run again", async t => {
    for (const failing of [undefined, required[0]]) {
        const { downloads, releaseRequests, downloadVencordFiles } = await fixture(t, required, { failing });
        for (let batch = 1; batch <= 2; batch++) {
            const repairs = await Promise.allSettled(Array.from({ length: 5 }, () => downloadVencordFiles()));
            assert.deepEqual(
                repairs.map(repair => repair.status),
                Array(5).fill(failing ? "rejected" : "fulfilled")
            );
            assert.equal(releaseRequests.length, batch);
            assert.equal(downloads.length, batch * required.length);
        }
    }
});

test("repair stays pending while a file replacement is outstanding after another replacement fails", async t => {
    const replacement = Promise.withResolvers();
    const started = Promise.withResolvers();
    const { downloadVencordFiles } = await fixture(t, required, {
        async replaceFile(source, destination) {
            if (destination.endsWith(required[0])) throw new Error("File replacement failed");
            if (destination.endsWith(required[1])) {
                started.resolve();
                await replacement.promise;
            }
            await rename(source, destination);
        }
    });
    let settled = false;
    const repair = downloadVencordFiles();
    const check = assert.rejects(repair, /File replacement failed/).then(() => {
        settled = true;
    });
    await started.promise;
    try {
        await setImmediate();
        assert.equal(settled, false);
    } finally {
        replacement.resolve();
        await check;
    }
});

test("install validity depends on the four core files and allows a legacy install without package.json", async t => {
    for (let mask = 0; mask < 1 << required.length; mask++) {
        const installed = required.filter((_, index) => mask & (1 << index));
        const { dir, isValidVencordInstall } = await fixture(t, [], { installed });
        assert.equal(await isValidVencordInstall(dir), installed.length === required.length);
    }
});

test("a directory at any required filename is an incomplete install", async t => {
    for (const directory of required) {
        const installed = required.filter(name => name !== directory);
        const { dir, isValidVencordInstall } = await fixture(t, [], { installed });
        await mkdir(join(dir, directory));
        assert.equal(await isValidVencordInstall(dir), false);
    }
});
