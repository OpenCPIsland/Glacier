/**
 * cpipe: the Disney Mix app's versioned content CDN (docs/MIX_API.md
 * section 2).
 *
 * - GET /cpipe?restrict=true&cv=<client version>[&v=<manifest version>]
 *   returns the manifest (Mix/CpipeManifestApi.cs). The app sends
 *   `Authorization: <cellophane_client_id_assets>`, a public token baked
 *   into every client, so only its presence is checked.
 * - GET /cpipe/files/[<v>/]<path> serves files named in the manifest
 *   from data/mix/cpipe/. The original CDN put a version segment in
 *   front of each path, so a leading all-digits segment is ignored.
 *
 * The manifest is the recreation's bundled one (version 00134,
 * 2017-02-15) with cdnRoot pointed here, the boot config's version set
 * by config.mix.cpipeConfigVersion, and one entry per desktop bundle
 * under data/mix/cpipe/AssetBundles/{windows64,standalonelinux64}/
 * (services/mixContent.ts). The bundle tree is scanned once at startup,
 * so newly imported bundles need a restart.
 */
import express from "express";
import path from "path";
import { existsSync, statSync } from "fs";
import config from "../config.ts";
import { scanContent } from "../services/mixContent.ts";
import manifestFile from "../../www/mix/cpipe-manifest.json";

const router = express.Router();
const FILES_ROOT = path.resolve(import.meta.dir, "../../www/mix/cpipe");
const CONFIG_PATH = "donotcopy/n7c4c656";
const CONTENT = scanContent(FILES_ROOT);

import crypto from "node:crypto";
import crc32c from "fast-crc32c";
import mime from "mime-types";
import { existsSync, statSync, readFileSync, type Stats } from "node:fs";

console.log(`[CPIPE] ${Object.keys(CONTENT).length} desktop bundle(s) listed in the manifest`);

function makeFakeUploadId(): string {
    return crypto.randomBytes(73).toString("base64url");
}
function makeXGoogHash(buffer: Buffer): string[] {
    const crc = crc32c.calculate(buffer, 32);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc);
    const crcB64 = crcBuf.toString("base64");
    const md5B64 = crypto.createHash("md5").update(buffer).digest("base64");
    return [`crc32c=${crcB64}`,`md5=${md5B64}`];
}

function setGoogleStorageHeaders(res: express.Response, buffer: Buffer, filePath: string, stat: Stats) {
    const date = new Date().toUTCString();
    const hashes = makeXGoogHash(buffer);

    res.setHeader("X-GUploader-UploadID", makeFakeUploadId());
    res.setHeader("ETag", `"${crypto.createHash("md5").update(buffer).digest("hex")}"`);
    res.setHeader("x-goog-generation", 1769443505036321);
    res.setHeader("x-goog-metageneration", 1);
    res.setHeader("x-goog-stored-content-encoding", "identity");
    res.setHeader("x-goog-stored-content-length", buffer.length);
    res.setHeader("x-goog-hash", hashes[0]);
    res.appendHeader("x-goog-hash", hashes[1]);
    res.setHeader("x-goog-storage-class", "STANDARD");
    res.setHeader("Server", "Apache-Coyote/1.1");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", "public, must-revalidate, proxy-revalidate, max-age=0");
    res.setHeader("Expires", date);
    res.setHeader("Date", date);
    res.setHeader("Last-Modified", stat.mtime.toUTCString());

    const type = mime.contentType(path.extname(filePath));
    if (type) res.setHeader("Content-Type", type);
}

router.use(express.static(FILES_ROOT, {
    acceptRanges: false,
    setHeaders(res, filePath, stat) {
        setGoogleStorageHeaders(res, filePath, stat);
    }
}));

router.get('/cpipe', (req, res) => {
    /*if (!req.headers.authorization) {
        return res.status(400).json({ error: 'missing authorization' });
    }*/
    const proto = (req.get('x-forwarded-proto') || req.protocol).split(',')[0].trim();
    const manifest = structuredClone((manifestFile as any).manifest);
    manifest.cdnRoot = `${proto}://${req.get('host')}/cpipe/files`;
    Object.assign(manifest.paths, CONTENT);
    manifest.paths[CONFIG_PATH] = { ...manifest.paths[CONFIG_PATH], v: config.mix.cpipeConfigVersion };
    const body = Buffer.from(JSON.stringify({ ...(manifestFile as any), manifest }));
	const response = { ...(manifestFile as any), manifest };
	const buffer = Buffer.from(JSON.stringify(response));

	setGoogleStorageHeaders(res, buffer, "manifest.json", {
    size: buffer.length,
    mtime: new Date()
	} as Stats);

	res.send(buffer);
});

router.get('/cpipe/files/*', (req, res, next) => {
    const segments = String((req.params as any)[0] ?? '').split('/');
    if (segments.length > 1 && /^\d+$/.test(segments[0])) segments.shift();
    const file = path.resolve(FILES_ROOT, segments.join('/'));
    if (!file.startsWith(FILES_ROOT + path.sep) || !existsSync(file) || !statSync(file).isFile()) {
        return next();
    }
    const stat = statSync(file);

    setGoogleStorageHeaders(res, readFileSync(file), file, stat);

    res.sendFile(file, {
        acceptRanges: false,
        lastModified: false,
        cacheControl: false,
        etag: false
    });
});

export default router;
