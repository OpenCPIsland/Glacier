import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import crc32c from "fast-crc32c";
import mime from "mime-types";
import { readFileSync } from "node:fs";

const router = express.Router();
const FILES_ROOT = path.resolve(import.meta.dir, "../../www/mix/cpipe");

router.get("/test", (req, res) => {

if (!Number.isSafeInteger(Number(req.query.goodUntil)) || !String(req.query.swid ?? "")) {
    return res.status(400).json({error: "Invalid parameters"});
}

const secret = "MyPrivateSecret";
let errorobject = {
    error: "",   
}
let clientobject = {
    goodUntil: Number(req.query.goodUntil),
    swid: String(req.query.swid ?? ""),
    data: {
        loginName: "Test",
        message: "Hello World!"
    },
    signature: ""
};
const payload = JSON.stringify({
    goodUntil: clientobject.goodUntil,
    swid: clientobject.swid,
    data: clientobject.data
});
clientobject.signature = crypto
    .createHmac("sha1", secret)
    .update(payload)
    .digest("base64");



const serverobject = clientobject;

const serverPayload = JSON.stringify({
    goodUntil: serverobject.goodUntil,
    swid: "{92302320-32039-AB39549-AB323493}",
    data: serverobject.data
});

const serverSignature = crypto
    .createHmac("sha1", secret)
    .update(serverPayload)
    .digest();

const clientSignature = Buffer.from(
    serverobject.signature,
    "base64"
);

const signatureValid =
    clientSignature.length === serverSignature.length &&
    crypto.timingSafeEqual(clientSignature, serverSignature);

if (!signatureValid) {
    errorobject.error = "Invalid signature!";
    res.status(400).json(errorobject);
} else if (serverobject.goodUntil < Date.now()) {
    errorobject.error = "Signature expired!";
    res.status(401).json(errorobject);
} else {
    res.json(clientobject);
}
});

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
function CDNMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
    let urlPath: string;
    try {
        urlPath = decodeURIComponent(req.path);
    } catch {
        return next();
    }
    const filePath = path.resolve(FILES_ROOT, "." + urlPath);
    if (!filePath.startsWith(FILES_ROOT + path.sep) &&
        filePath !== FILES_ROOT) {
        return next();
    }
    const contentType = mime.contentType(path.extname(filePath));
	console.log(`[CDN] Middleware: ${req.method} ${req.url} Content-Type: ${contentType}`);
    next();
}
router.use(CDNMiddleware);
router.use(express.static(FILES_ROOT, {
    acceptRanges: false,
    setHeaders(res, filePath, stat) {
        const buffer = readFileSync(filePath);
        const now = new Date();
        const date = now.toUTCString();
        const hashes = makeXGoogHash(buffer);
        res.setHeader("X-GUploader-UploadID", makeFakeUploadId());
        res.setHeader("ETag",`"${crypto.createHash("md5").update(buffer).digest("hex")}"`);
        res.setHeader("x-goog-generation", 1769443505036321);
        res.setHeader("x-goog-metageneration", 1);
        res.setHeader("x-goog-stored-content-encoding", "identity");
        res.setHeader("x-goog-stored-content-length", stat.size);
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
        if (type) {
            res.setHeader("Content-Type", type);
        }
    }
}));
export default router;