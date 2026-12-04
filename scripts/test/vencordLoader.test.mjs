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

async function fixture(
    t,
    assetNames,
    { installed = [], failing, releaseBody, replaceFile = rename, custom = false, directory, version = "new" } = {}
) {
    const dir = directory ?? (await mkdtemp(join(tmpdir(), "vesktop-vencord-test-")));
    if (!directory) t.after(() => rm(dir, { recursive: true, force: true }));
    await Promise.all(installed.map(name => writeFile(join(dir, name), `old ${name}`)));

    const assets = assetNames.map(name => ({ name, browser_download_url: `https://assets.example/${name}` }));
    const downloads = [];
    const releaseRequests = [];
    const module = { exports: {} };
    runInNewContext(bundle.text, {
        module,
        process: { env: {} },
        require(name) {
            if (name === "main/vencordFilesDir") return { VENCORD_FILES_DIR: dir, IS_CUSTOM_VENCORD_DIR: custom };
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
            return asset.name === failing
                ? new Response(null, { status: 500 })
                : new Response(`${version} ${asset.name}`);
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
    const { downloads, downloadVencordFiles, getInstalledVencordDir, isValidVencordInstall } = await fixture(t, [
        ...optional,
        ...required.toReversed(),
        "vencord.user.js"
    ]);
    const dir = await downloadVencordFiles();
    assert.equal(await getInstalledVencordDir(), dir);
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
        custom: true,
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

test("a failed publication preserves every file of the previous installation", async t => {
    for (const previous of ["legacy", "published"]) {
        const initial = await fixture(t, required, {
            installed: previous === "legacy" ? required : [],
            version: "old"
        });
        const oldDir = previous === "published" ? await initial.downloadVencordFiles() : initial.dir;
        const { downloadVencordFiles, getInstalledVencordDir } = await fixture(t, required, {
            directory: initial.dir,
            async replaceFile(source, destination) {
                if (destination.endsWith(required[0]) || destination.endsWith("current"))
                    throw new Error("Publish failed");
                await rename(source, destination);
            }
        });
        const entries = await readdir(initial.dir);
        await assert.rejects(downloadVencordFiles(), /Publish failed/);
        assert.equal(await getInstalledVencordDir(), oldDir);
        assert.deepEqual(await readdir(initial.dir), entries);
        for (const name of required) assert.equal(await readFile(join(oldDir, name), "utf8"), `old ${name}`);
    }
});

test("overlapping publishers only expose complete releases and keep older readers working", async t => {
    for (const order of [
        [0, 1],
        [1, 0]
    ]) {
        const initial = await fixture(t, required, { installed: required });
        const ready = Array.from({ length: 2 }, () => Promise.withResolvers());
        const publish = Array.from({ length: 2 }, () => Promise.withResolvers());
        const writers = await Promise.all(
            ready.map(async (gate, index) =>
                fixture(t, required, {
                    directory: initial.dir,
                    version: String(index),
                    async replaceFile(source, destination) {
                        gate.resolve();
                        await publish[index].promise;
                        await rename(source, destination);
                    }
                })
            )
        );
        const installs = writers.map(writer => writer.downloadVencordFiles());
        await Promise.all(ready.map(gate => gate.promise));
        assert.equal(await initial.getInstalledVencordDir(), initial.dir);

        const dirs = [];
        for (const index of order) {
            publish[index].resolve();
            dirs[index] = await installs[index];
            assert.equal(await initial.getInstalledVencordDir(), dirs[index]);
        }
        for (const index of order) {
            for (const name of required) {
                assert.equal(await readFile(join(dirs[index], name), "utf8"), `${index} ${name}`);
                assert.equal(await readFile(join(initial.dir, name), "utf8"), `old ${name}`);
            }
        }
    }
});

test("custom installations still update the chosen directory directly", async t => {
    const { dir, downloadVencordFiles, getInstalledVencordDir } = await fixture(t, required, { custom: true });
    assert.equal(await downloadVencordFiles(), dir);
    assert.equal(await getInstalledVencordDir(), dir);
    assert.deepEqual(await readdir(dir), [...required, "package.json"].toSorted());
});
