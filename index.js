require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    maxHttpBufferSize: 2e6,
    pingTimeout: 60000,
    pingInterval: 25000
});

app.use(express.json({ limit: '450kb' }));

// ============================================================================
// 1. ZERO-DEPENDENCY SAME-ORIGIN LOGO & FAVICON GENERATOR (FIXES GOOGLE GLOBE)
// ============================================================================
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192" width="192" height="192">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="55%" stop-color="#ea580c"/>
      <stop offset="100%" stop-color="#e11d48"/>
    </linearGradient>
  </defs>
  <rect width="192" height="192" rx="44" fill="url(#g)"/>
  <text x="96" y="122" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-weight="900" font-size="82" letter-spacing="-3" fill="#ffffff">RM</text>
</svg>`;

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildBrandPng(size) {
    const bitmapRM = [
        "1111100001100011",
        "1100110001110111",
        "1100011001111111",
        "1100110001101011",
        "1111100001100011",
        "1101100001100011",
        "1100110001100011",
        "1100011001100011",
        "1100011001100011"
    ];
    const rows = bitmapRM.length;
    const cols = bitmapRM[0].length;
    const raw = Buffer.alloc((size * 4 + 1) * size);
    const cx = size / 2;
    const cy = size / 2;
    const radius = size * 0.47;
    const scale = size / 24;
    const startX = (size - cols * scale) / 2;
    const startY = (size - rows * scale) / 2;

    for (let y = 0; y < size; y++) {
        const rowOff = y * (size * 4 + 1);
        raw[rowOff] = 0;
        for (let x = 0; x < size; x++) {
            const p = rowOff + 1 + x * 4;
            const dx = x + 0.5 - cx;
            const dy = y + 0.5 - cy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > radius + 0.75) {
                raw[p] = raw[p + 1] = raw[p + 2] = raw[p + 3] = 0;
                continue;
            }
            const alpha = dist > radius - 0.75 ? Math.max(0, Math.min(255, Math.round((radius + 0.75 - dist) * 170))) : 255;
            const t = (x + y) / (2 * size);
            let r = Math.round(245 + (225 - 245) * t);
            let g = Math.round(158 + (29 - 158) * t);
            let b = Math.round(11 + (72 - 11) * t);

            const gx = Math.floor((x - startX) / scale);
            const gy = Math.floor((y - startY) / scale);
            if (gy >= 0 && gy < rows && gx >= 0 && gx < cols && bitmapRM[gy][gx] === '1') {
                r = 255; g = 255; b = 255;
            }
            raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = alpha;
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function buildBrandIco(pngBuf, size) {
    const header = Buffer.alloc(22);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);
    header[6] = size >= 256 ? 0 : size;
    header[7] = size >= 256 ? 0 : size;
    header[8] = 0;
    header[9] = 0;
    header.writeUInt16LE(1, 10);
    header.writeUInt16LE(32, 12);
    header.writeUInt32LE(pngBuf.length, 14);
    header.writeUInt32LE(22, 18);
    return Buffer.concat([header, pngBuf]);
}

const LOGO_PNG_192 = buildBrandPng(192);
const LOGO_PNG_48 = buildBrandPng(48);
const FAVICON_ICO = buildBrandIco(LOGO_PNG_48, 48);

app.get('/logo-192.png', (req, res) => {
    const customPng = path.join(__dirname, 'public', 'android-chrome-192x192.png');
    res.set('Cache-Control', 'public, max-age=86400');
    if (fs.existsSync(customPng)) {
        return res.sendFile(customPng);
    }
    res.set('Content-Type', 'image/png');
    res.send(LOGO_PNG_192);
});

app.get('/favicon.ico', (req, res) => {
    const customIco = path.join(__dirname, 'public', 'favicon.ico');
    res.set('Cache-Control', 'public, max-age=86400');
    if (fs.existsSync(customIco)) {
        return res.sendFile(customIco);
    }
    res.set('Content-Type', 'image/x-icon');
    res.send(FAVICON_ICO);
});

app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
});

app.use(express.static(path.join(__dirname, 'public'), { etag: false, maxAge: 0 }));

// ============================================================================
// 2. BIOMETRIC-FIRST (WEBAUTHN / FIDO2) DEVELOPER VAULT + OPTIONAL LATER PIN
// ============================================================================
const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'dev-store.json');
const SESSION_HMAC_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const DEFAULT_PAYMENT_CONFIG = {
    upiId: process.env.UPI_ID || "BHARATPE.8001362463@fbpe",
    qrDataUrl: process.env.UPI_QR_DATA_URL || "",
    buyMeCoffeeUrl: process.env.BUYMEACOFFEE_URL || "https://www.buymeacoffee.com/randommeet",
    ethAddress: process.env.ETH_ADDRESS || "0xE128CbFf52A3535aFca2cb5EFA466bEacc1De1fc",
    solAddress: process.env.SOL_ADDRESS || "Gsf47T2RJDzS78efZTtdbYQLaj6bBK4t7sPhwMguJCPF",
    updatedAt: new Date().toISOString()
};

let devStore = {
    paymentConfig: { ...DEFAULT_PAYMENT_CONFIG },
    passkeys: [],
    customPinHash: null // Format: "<hexSalt>:<hexScryptHash>" (Set anytime later inside unlocked vault)
};

function loadDevStore() {
    // 1. Restore passkeys & optional PIN from Render Env Backup if provided
    if (process.env.DEV_AUTH_BACKUP) {
        try {
            const authObj = JSON.parse(Buffer.from(process.env.DEV_AUTH_BACKUP, 'base64').toString('utf8'));
            if (authObj && Array.isArray(authObj.passkeys)) devStore.passkeys = authObj.passkeys;
            if (authObj && typeof authObj.customPinHash === 'string') devStore.customPinHash = authObj.customPinHash;
        } catch (e) {
            console.warn("DEV_AUTH_BACKUP parse notice:", e.message);
        }
    }

    // 2. Overlay local disk store if present
    try {
        if (fs.existsSync(STORE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
            if (parsed && parsed.paymentConfig) {
                devStore.paymentConfig = { ...DEFAULT_PAYMENT_CONFIG, ...parsed.paymentConfig };
            }
            if (parsed && Array.isArray(parsed.passkeys) && parsed.passkeys.length > 0) {
                devStore.passkeys = parsed.passkeys;
            }
            if (parsed && typeof parsed.customPinHash === 'string') {
                devStore.customPinHash = parsed.customPinHash;
            }
        }
    } catch (e) {
        console.warn("Dev store load fallback:", e.message);
    }
}

function saveDevStore() {
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(STORE_FILE, JSON.stringify(devStore, null, 2), { mode: 0o600 });
    } catch (e) {
        console.warn("Dev store disk write notice:", e.message);
    }
}

loadDevStore();

function isVaultConfigured() {
    return devStore.passkeys.length > 0 || Boolean(devStore.customPinHash);
}

function hashCustomPin(rawPin) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(rawPin, salt, 32).toString('hex');
    return `${salt}:${derived}`;
}

function verifyCustomPin(inputPin) {
    if (!devStore.customPinHash || typeof inputPin !== 'string') return false;
    const parts = devStore.customPinHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, storedHex] = parts;
    const derived = crypto.scryptSync(inputPin, salt, 32);
    const storedBuf = Buffer.from(storedHex, 'hex');
    return derived.length === storedBuf.length && crypto.timingSafeEqual(derived, storedBuf);
}

function issueAdminToken() {
    const payload = Buffer.from(JSON.stringify({
        role: 'owner',
        exp: Date.now() + 30 * 60 * 1000,
        nonce: crypto.randomBytes(12).toString('hex')
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', SESSION_HMAC_SECRET).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}

function extractBearerToken(req) {
    const auth = req.headers.authorization || '';
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function verifyAdminToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', SESSION_HMAC_SECRET).update(payload).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return false;
    try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return data.role === 'owner' && typeof data.exp === 'number' && data.exp > Date.now();
    } catch (e) {
        return false;
    }
}

function requireAdminAuth(req, res, next) {
    if (!verifyAdminToken(extractBearerToken(req))) {
        return res.status(401).json({ error: 'Unauthorized or expired dev session.' });
    }
    next();
}

const devAuthRateMap = new Map();
function devRateLimiter(req, res, next) {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
    const now = Date.now();
    let rec = devAuthRateMap.get(ip);
    if (!rec || now - rec.start > 15 * 60 * 1000) {
        rec = { start: now, count: 0 };
        devAuthRateMap.set(ip, rec);
    }
    rec.count++;
    if (rec.count > 30) {
        return res.status(429).json({ error: 'Too many authentication attempts. Wait 15 minutes.' });
    }
    next();
}

const webauthnChallenges = new Map();
function createChallenge(key, rpId) {
    const challenge = crypto.randomBytes(32).toString('base64url');
    webauthnChallenges.set(key, { challenge, rpId, expiresAt: Date.now() + 120000 });
    return challenge;
}

function consumeChallenge(key) {
    const rec = webauthnChallenges.get(key);
    webauthnChallenges.delete(key);
    if (!rec || rec.expiresAt < Date.now()) return null;
    return rec;
}

function getRpId(req) {
    const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
    return host.split(':')[0].toLowerCase();
}

// Public Read-Only Payment Config
app.get('/api/payment-config', (req, res) => {
    res.json(devStore.paymentConfig);
});

// Vault Status (Tells UI whether First-Time Biometric Setup or Locked View should show)
app.get('/api/dev/status', (req, res) => {
    const rpId = getRpId(req);
    const domainPasskeys = devStore.passkeys.filter(k => k.rpId === rpId);
    res.json({
        isSetupComplete: isVaultConfigured(),
        hasBiometricKey: domainPasskeys.length > 0,
        totalDevices: devStore.passkeys.length,
        hasCustomPin: Boolean(devStore.customPinHash)
    });
});

// Step 1: Register Face ID / Touch ID / Fingerprint
// First-time claim requires NO PIN. Adding extra devices later requires an unlocked session token.
app.post('/api/dev/webauthn/register-options', devRateLimiter, (req, res) => {
    if (isVaultConfigured() && !verifyAdminToken(extractBearerToken(req))) {
        return res.status(403).json({ error: 'Vault already locked. Unlock first to add another device.' });
    }
    const rpId = getRpId(req);
    const challenge = createChallenge(`reg:${rpId}`, rpId);
    const userId = crypto.createHash('sha256').update('randommeet-owner-id').digest('base64url');

    res.json({
        challenge,
        rp: { name: 'RandomMeet Developer Vault', id: rpId },
        user: { id: userId, name: 'owner@randommeet.online', displayName: 'RandomMeet Owner' },
        pubKeyCredParams: [
            { alg: -7, type: 'public-key' },
            { alg: -257, type: 'public-key' }
        ],
        authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred'
        },
        timeout: 60000
    });
});

// Step 2: Verify & Save Hardware Biometric Public Key
app.post('/api/dev/webauthn/register-verify', devRateLimiter, (req, res) => {
    if (isVaultConfigured() && !verifyAdminToken(extractBearerToken(req))) {
        return res.status(403).json({ error: 'Vault already locked. Unlock first to add another device.' });
    }

    const { credentialId, publicKeySpki, alg, clientDataJSON } = req.body || {};
    const rpId = getRpId(req);
    const expected = consumeChallenge(`reg:${rpId}`);
    if (!expected) {
        return res.status(400).json({ error: 'Registration challenge expired. Try again.' });
    }

    try {
        const clientData = JSON.parse(Buffer.from(clientDataJSON, 'base64').toString('utf8'));
        if (clientData.type !== 'webauthn.create' || clientData.challenge !== expected.challenge) {
            return res.status(400).json({ error: 'Challenge verification failed.' });
        }

        const spkiBuf = Buffer.from(publicKeySpki, 'base64');
        crypto.createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });

        devStore.passkeys = devStore.passkeys.filter(k => k.credentialId !== credentialId);
        devStore.passkeys.push({
            credentialId,
            publicKeySpki,
            alg: typeof alg === 'number' ? alg : -7,
            rpId,
            createdAt: new Date().toISOString()
        });
        if (devStore.passkeys.length > 5) devStore.passkeys.shift();
        saveDevStore();

        res.json({ ok: true, token: issueAdminToken() });
    } catch (e) {
        res.status(400).json({ error: 'Invalid biometric key format: ' + e.message });
    }
});

// Step 3: Biometric Unlock Challenge
app.post('/api/dev/webauthn/login-options', devRateLimiter, (req, res) => {
    const rpId = getRpId(req);
    const domainPasskeys = devStore.passkeys.filter(k => k.rpId === rpId);
    if (domainPasskeys.length === 0) {
        return res.status(404).json({ error: 'No Face ID / Fingerprint registered on this domain yet.' });
    }
    const challenge = createChallenge(`login:${rpId}`, rpId);

    res.json({
        challenge,
        rpId,
        allowCredentials: domainPasskeys.map(k => ({ id: k.credentialId, type: 'public-key' })),
        userVerification: 'required',
        timeout: 60000
    });
});

// Step 4: Cryptographic Biometric Signature Verification
app.post('/api/dev/webauthn/login-verify', devRateLimiter, (req, res) => {
    const { credentialId, authenticatorData, clientDataJSON, signature } = req.body || {};
    const rpId = getRpId(req);
    const expected = consumeChallenge(`login:${rpId}`);
    if (!expected) {
        return res.status(400).json({ error: 'Biometric challenge expired. Try again.' });
    }

    const storedCred = devStore.passkeys.find(k => k.credentialId === credentialId && k.rpId === rpId);
    if (!storedCred) {
        return res.status(403).json({ error: 'Unrecognized hardware biometric key.' });
    }

    try {
        const clientDataBuf = Buffer.from(clientDataJSON, 'base64');
        const clientData = JSON.parse(clientDataBuf.toString('utf8'));
        if (clientData.type !== 'webauthn.get' || clientData.challenge !== expected.challenge) {
            return res.status(403).json({ error: 'Challenge mismatch.' });
        }

        const authBuf = Buffer.from(authenticatorData, 'base64');
        if (authBuf.length < 37) {
            return res.status(400).json({ error: 'Malformed authenticatorData.' });
        }

        const expectedRpHash = crypto.createHash('sha256').update(storedCred.rpId).digest();
        if (!crypto.timingSafeEqual(authBuf.subarray(0, 32), expectedRpHash)) {
            return res.status(403).json({ error: 'Domain RP hash mismatch.' });
        }

        const flags = authBuf[32];
        if ((flags & 0x01) === 0 || (flags & 0x04) === 0) {
            return res.status(403).json({ error: 'Biometric user verification required.' });
        }

        const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
        const signedPayload = Buffer.concat([authBuf, clientDataHash]);
        const pubKey = crypto.createPublicKey({
            key: Buffer.from(storedCred.publicKeySpki, 'base64'),
            format: 'der',
            type: 'spki'
        });

        const sigBuf = Buffer.from(signature, 'base64');
        const isValid = crypto.verify('sha256', signedPayload, pubKey, sigBuf);
        if (!isValid) {
            return res.status(403).json({ error: 'Biometric signature invalid.' });
        }

        res.json({ ok: true, token: issueAdminToken() });
    } catch (e) {
        res.status(403).json({ error: 'Biometric verification failed.' });
    }
});

// Optional Backup PIN: Set or Change Anytime AFTER Unlocking via Face/Fingerprint
app.post('/api/dev/set-pin', requireAdminAuth, (req, res) => {
    const { newPin } = req.body || {};
    if (typeof newPin !== 'string' || newPin.trim().length < 4 || newPin.trim().length > 64) {
        return res.status(400).json({ error: 'PIN must be between 4 and 64 characters.' });
    }
    devStore.customPinHash = hashCustomPin(newPin.trim());
    saveDevStore();
    res.json({ ok: true, hasCustomPin: true });
});

// Unlock Using Optional Backup PIN (Only works after owner has set a PIN inside vault)
app.post('/api/dev/pin-login', devRateLimiter, (req, res) => {
    const { pin } = req.body || {};
    if (!devStore.customPinHash) {
        return res.status(400).json({ error: 'No backup PIN set yet. Unlock using Face ID / Fingerprint.' });
    }
    if (!verifyCustomPin(pin)) {
        return res.status(403).json({ error: 'Incorrect Backup PIN.' });
    }
    res.json({ ok: true, token: issueAdminToken() });
});

// Export Safe Render Env Backup String (Preserves Face ID + PIN + Payments across Render restarts)
app.get('/api/dev/backup-env', requireAdminAuth, (req, res) => {
    const authBackup = Buffer.from(JSON.stringify({
        passkeys: devStore.passkeys,
        customPinHash: devStore.customPinHash
    })).toString('base64');

    const lines = [
        `DEV_AUTH_BACKUP=${authBackup}`,
        `UPI_ID=${devStore.paymentConfig.upiId || ''}`,
        `BUYMEACOFFEE_URL=${devStore.paymentConfig.buyMeCoffeeUrl || ''}`,
        `ETH_ADDRESS=${devStore.paymentConfig.ethAddress || ''}`,
        `SOL_ADDRESS=${devStore.paymentConfig.solAddress || ''}`
    ];
    res.json({ envText: lines.join('\n') });
});

// Protected Live Payment Update Endpoint (Instant UI Broadcast to All Connected Users)
app.post('/api/payment-config', requireAdminAuth, (req, res) => {
    const body = req.body || {};
    const upiId = typeof body.upiId === 'string' ? body.upiId.trim().slice(0, 120) : '';
    const buyMeCoffeeUrl = typeof body.buyMeCoffeeUrl === 'string' ? body.buyMeCoffeeUrl.trim().slice(0, 240) : '';
    const ethAddress = typeof body.ethAddress === 'string' ? body.ethAddress.trim().slice(0, 120) : '';
    const solAddress = typeof body.solAddress === 'string' ? body.solAddress.trim().slice(0, 120) : '';
    const qrDataUrl = typeof body.qrDataUrl === 'string' ? body.qrDataUrl.trim() : '';

    if (buyMeCoffeeUrl && !/^https:\/\/[a-zA-Z0-9.-]+/.test(buyMeCoffeeUrl)) {
        return res.status(400).json({ error: 'Global payment link must start with https://' });
    }

    if (qrDataUrl) {
        if (qrDataUrl.length > 320000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(qrDataUrl)) {
            return res.status(400).json({ error: 'Invalid QR image format or size too large (max ~240KB).' });
        }
    }

    devStore.paymentConfig = {
        upiId,
        qrDataUrl,
        buyMeCoffeeUrl,
        ethAddress,
        solAddress,
        updatedAt: new Date().toISOString()
    };
    saveDevStore();

    io.emit('payment-config-updated', devStore.paymentConfig);
    res.json({ ok: true, paymentConfig: devStore.paymentConfig });
});

// ============================================================================
// 3. WEBRTC ICE/TURN RELAY & SIGNALING ENGINE (100% UNCHANGED & PROTECTED)
// ============================================================================
let cachedIceServers = null;
let lastIceFetch = 0;

function getStaticFallbackIceServers() {
    const turnHost = process.env.TURN_URL || "global.relay.metered.ca";
    const turnUser = process.env.TURN_USERNAME || "eb5ef206ad4b56f7c91347f4";
    const turnPass = process.env.TURN_CREDENTIAL || "ELkjSHNeiKI1svYE";

    return [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
        { urls: "stun:stun2.l.google.com:19302" },
        { urls: "stun:stun.relay.metered.ca:80" },
        { urls: `turn:${turnHost}:80`, username: turnUser, credential: turnPass },
        { urls: `turn:${turnHost}:80?transport=tcp`, username: turnUser, credential: turnPass },
        { urls: `turn:${turnHost}:443`, username: turnUser, credential: turnPass },
        { urls: `turn:${turnHost}:443?transport=tcp`, username: turnUser, credential: turnPass },
        { urls: `turns:${turnHost}:443?transport=tcp`, username: turnUser, credential: turnPass },
        { urls: `turn:${turnHost}:3478`, username: turnUser, credential: turnPass },
        { urls: `turn:${turnHost}:3478?transport=tcp`, username: turnUser, credential: turnPass },
        { urls: "turn:free.expressturn.com:3478", username: "000000002106630972", credential: "YUbWpt+T7WM3dguWcIF/ocLGKPU=" },
        { urls: "turn:free.expressturn.com:3478?transport=tcp", username: "000000002106630972", credential: "YUbWpt+T7WM3dguWcIF/ocLGKPU=" }
    ];
}

async function getLiveIceServers() {
    const now = Date.now();
    if (cachedIceServers && (now - lastIceFetch < 480000)) {
        return cachedIceServers;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);

    try {
        const apiKey = process.env.METERED_API_KEY || "f558e7d08cc69aa9b9eb0713257cbdcfa88f";
        const appName = process.env.METERED_APP_NAME || "randommeet";
        const response = await fetch(
            `https://${appName}.metered.live/api/v1/turn/credentials?apiKey=${apiKey}`,
            { signal: controller.signal }
        );
        clearTimeout(timeoutId);

        if (response.ok) {
            const servers = await response.json();
            if (Array.isArray(servers) && servers.length > 0) {
                const fallbackList = getStaticFallbackIceServers();
                const combined = [...servers];
                for (const fb of fallbackList) {
                    if (!combined.some(s => s.urls === fb.urls)) {
                        combined.push(fb);
                    }
                }
                cachedIceServers = combined;
                lastIceFetch = now;
                return cachedIceServers;
            }
        }
    } catch (err) {
        clearTimeout(timeoutId);
        console.warn("Metered REST API notice, using static multi-port relays:", err.message);
    }

    cachedIceServers = getStaticFallbackIceServers();
    lastIceFetch = now;
    return cachedIceServers;
}

app.get('/api/ice-config', async (req, res) => {
    const iceServers = await getLiveIceServers();
    res.json({ iceServers });
});

app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        onlineUsers: io.engine.clientsCount,
        waitingCount: waitingQueue.size,
        activePairsCount: activePairs.size / 2
    });
});

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const waitingQueue = new Map();
const activePairs = new Map();

function getClientIp(socket) {
    const forwarded = socket.handshake.headers['x-forwarded-for'];
    if (forwarded) return forwarded.split(',')[0].trim();
    return socket.handshake.address || '';
}

function normalizePrefs(prefs) {
    const safe = (prefs && typeof prefs === 'object') ? prefs : {};
    return {
        myGender: (safe.myGender === 'girl' || safe.myGender === 'boy') ? safe.myGender : 'boy',
        lookingFor: (safe.lookingFor === 'girl' || safe.lookingFor === 'boy' || safe.lookingFor === 'any') ? safe.lookingFor : 'any',
        region: typeof safe.region === 'string' && safe.region.trim() ? safe.region.trim().toLowerCase() : 'global'
    };
}

function isGenderCompatible(prefsA, prefsB) {
    const aMatchesB = (prefsA.lookingFor === 'any' || prefsA.lookingFor === prefsB.myGender);
    const bMatchesA = (prefsB.lookingFor === 'any' || prefsB.lookingFor === prefsA.myGender);
    return aMatchesB && bMatchesA;
}

function isRegionCompatible(prefsA, prefsB) {
    return (
        prefsA.region === 'global' ||
        prefsB.region === 'global' ||
        prefsA.region === prefsB.region
    );
}

function pruneStaleWaitingQueue() {
    for (const [sockId] of waitingQueue) {
        if (!io.sockets.sockets.has(sockId) || activePairs.has(sockId)) {
            waitingQueue.delete(sockId);
        }
    }
}

let broadcastTimer = null;

function executeStatusBroadcast() {
    broadcastTimer = null;
    pruneStaleWaitingQueue();
    const totalLive = io.engine.clientsCount;
    const hasSomeoneWaiting = totalLive >= 2 && waitingQueue.size > 0;

    io.emit('live-users', totalLive);
    io.emit('waiting-status', { hasRealStranger: hasSomeoneWaiting });
}

function scheduleStatusBroadcast() {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(executeStatusBroadcast, 350);
}

setInterval(executeStatusBroadcast, 5000);

function findBestMatchSocketId(candidateEntry) {
    const myPrefs = candidateEntry.prefs;
    let tier2MatchId = null;
    let tier3FallbackId = null;

    for (const [otherId, other] of waitingQueue) {
        if (otherId === candidateEntry.socketId) continue;
        if (!io.sockets.sockets.has(otherId) || activePairs.has(otherId)) {
            waitingQueue.delete(otherId);
            continue;
        }

        if (!tier3FallbackId) {
            tier3FallbackId = otherId;
        }

        const genderOk = isGenderCompatible(myPrefs, other.prefs);
        const regionOk = isRegionCompatible(myPrefs, other.prefs);

        if (genderOk && regionOk) {
            return otherId;
        }

        if (genderOk && !tier2MatchId) {
            tier2MatchId = otherId;
        }
    }

    return tier2MatchId || tier3FallbackId;
}

function pairTwoUsers(entryA, entryB) {
    const sockA = io.sockets.sockets.get(entryA.socketId);
    const sockB = io.sockets.sockets.get(entryB.socketId);
    if (!sockA || !sockB) return false;

    waitingQueue.delete(sockA.id);
    waitingQueue.delete(sockB.id);

    activePairs.set(sockA.id, sockB.id);
    activePairs.set(sockB.id, sockA.id);

    sockA.emit('matched', { partnerId: sockB.id, initiator: true });
    sockB.emit('matched', { partnerId: sockA.id, initiator: false });
    return true;
}

function allowSocketAction(socket, bucketKey, maxPerWindow, windowMs) {
    const now = Date.now();
    if (!socket.rateLimits) socket.rateLimits = {};
    let bucket = socket.rateLimits[bucketKey];
    if (!bucket || (now - bucket.start > windowMs)) {
        bucket = { start: now, count: 0 };
        socket.rateLimits[bucketKey] = bucket;
    }
    bucket.count++;
    return bucket.count <= maxPerWindow;
}

io.on('connection', (socket) => {
    scheduleStatusBroadcast();

    socket.on('ping', () => socket.emit('pong'));

    socket.on('join', (preferences) => {
        if (!allowSocketAction(socket, 'join', 8, 5000)) return;

        const existingPartner = activePairs.get(socket.id);
        if (existingPartner) {
            activePairs.delete(socket.id);
            activePairs.delete(existingPartner);
            io.to(existingPartner).emit('peer-disconnected');
        }

        waitingQueue.delete(socket.id);

        const clientEntry = {
            socketId: socket.id,
            ip: getClientIp(socket),
            prefs: normalizePrefs(preferences),
            joinedAt: Date.now()
        };

        const matchSocketId = findBestMatchSocketId(clientEntry);

        if (matchSocketId) {
            const partnerEntry = waitingQueue.get(matchSocketId);
            waitingQueue.delete(matchSocketId);
            if (!partnerEntry || !pairTwoUsers(clientEntry, partnerEntry)) {
                waitingQueue.set(socket.id, clientEntry);
            }
        } else {
            waitingQueue.set(socket.id, clientEntry);
        }

        scheduleStatusBroadcast();
    });

    socket.on('offer', (data) => {
        if (!allowSocketAction(socket, 'sdp', 20, 5000)) return;
        if (!data || !data.partnerId) return;
        if (activePairs.get(socket.id) !== data.partnerId) return;
        io.to(data.partnerId).emit('offer', {
            ...data,
            from: socket.id
        });
    });

    socket.on('answer', (data) => {
        if (!allowSocketAction(socket, 'sdp', 20, 5000)) return;
        if (!data || !data.partnerId) return;
        if (activePairs.get(socket.id) !== data.partnerId) return;
        io.to(data.partnerId).emit('answer', {
            ...data,
            from: socket.id
        });
    });

    socket.on('ice-candidate', (data) => {
        if (!allowSocketAction(socket, 'ice', 120, 5000)) return;
        if (!data || !data.partnerId) return;
        if (activePairs.get(socket.id) !== data.partnerId) return;
        io.to(data.partnerId).emit('ice-candidate', {
            candidate: data.candidate,
            partnerId: data.partnerId,
            from: socket.id
        });
    });

    socket.on('chat-message', (data) => {
        if (!allowSocketAction(socket, 'chat', 450, 10000)) return;
        if (!data || !data.partnerId || typeof data.message !== 'string') return;
        if (activePairs.get(socket.id) !== data.partnerId) return;
        io.to(data.partnerId).emit('chat-message', {
            message: data.message,
            from: socket.id
        });
    });

    function cleanUpDisconnect(sockId) {
        waitingQueue.delete(sockId);
        const partnerId = activePairs.get(sockId);
        if (partnerId) {
            activePairs.delete(sockId);
            activePairs.delete(partnerId);
            io.to(partnerId).emit('peer-disconnected');
        }
        scheduleStatusBroadcast();
    }

    socket.on('skip', () => cleanUpDisconnect(socket.id));
    socket.on('disconnect', () => cleanUpDisconnect(socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`RandomMeet Core active on port ${PORT}`);
});
