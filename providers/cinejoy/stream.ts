import { ProviderContext, Stream, TextTracks } from "../types";

const CINEJOY_ORIGIN = "https://cinejoy.pk";
const WING_API = "https://api2.wing.st";
const FALLBACK_SERVERS: Array<{ name: string; status?: string; "4k"?: boolean }> = [
  { name: "Light", "4k": true },
  { name: "Nebula" },
  { name: "Solara" },
  { name: "Polaris" },
];

// P-256 uncompressed server public key embedded in https://api2.wing.st/crush.wasm
const GATEWAY_SERVER_PUB_HEX =
  "045c88a0ae33c683a4872590b04b22f4774a4fe1c6ecf74785c74a919a71207ca94f9e6b5a7854c3aa3b44ee46bc444fea694b9f23bcd80f864ecbef48c1ef6e14";

const PREFERRED_SUB_LANGS = [
  "en",
  "hi",
  "es",
  "fr",
  "de",
  "pt",
  "ar",
  "it",
  "ru",
  "ta",
  "te",
  "ml",
  "kn",
  "ko",
  "ja",
  "zh",
  "tr",
  "id",
];
const MAX_SUBTITLES_PER_STREAM = 60;
const MAX_EXTERNAL_SUBS_PER_LANG = 2;

let cachedServers: Array<{ name: string; status?: string; "4k"?: boolean }> = [
  ...FALLBACK_SERVERS,
];
let lastServerFetchTime = 0;
let cachedWasmBytes: Uint8Array | null = null;
let cachedServerPub: Uint8Array | null = null;

// ---------------------------------------------------------------------------
// Byte helpers (sandbox-safe, no Node Buffer, full UTF-8 support)
// ---------------------------------------------------------------------------

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < arrays.length; i++) total += arrays[i].length;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < arrays.length; i++) {
    out.set(arrays[i], off);
    off += arrays[i].length;
  }
  return out;
}

function toUint8Array(rawData: any): Uint8Array {
  if (!rawData) return new Uint8Array(0);
  if (rawData instanceof Uint8Array) return rawData;
  if (rawData instanceof ArrayBuffer) return new Uint8Array(rawData);
  if (ArrayBuffer.isView(rawData)) {
    return new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength);
  }
  if (typeof rawData === "string") return utf8Encode(rawData);
  if (Array.isArray(rawData)) return new Uint8Array(rawData);
  // Node-style Buffer JSON ({type:"Buffer",data:[...]}) from some transports
  if (rawData && Array.isArray(rawData.data)) return new Uint8Array(rawData.data);
  return new Uint8Array(0);
}

function utf8Encode(str: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(++i);
      const cp = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") {
    try {
      return new TextDecoder("utf-8").decode(bytes);
    } catch {}
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      const cp =
        (((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += "\ufffd";
    }
  }
  return out;
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  const c: any = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

// ---------------------------------------------------------------------------
// Pure-JS SHA-256, HMAC-SHA256, HKDF-SHA256
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256(msg: Uint8Array): Uint8Array {
  const len = msg.length;
  const bitLen = len * 8;
  const padLen = ((len + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(msg);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0, false);
  odv.setUint32(4, h1, false);
  odv.setUint32(8, h2, false);
  odv.setUint32(12, h3, false);
  odv.setUint32(16, h4, false);
  odv.setUint32(20, h5, false);
  odv.setUint32(24, h6, false);
  odv.setUint32(28, h7, false);
  return out;
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const k = key.length > 64 ? sha256(key) : key;
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kv = i < k.length ? k[i] : 0;
    ipad[i] = kv ^ 0x36;
    opad[i] = kv ^ 0x5c;
  }
  return sha256(concatBytes(opad, sha256(concatBytes(ipad, msg))));
}

function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const actualSalt = salt.length ? salt : new Uint8Array(32);
  const prk = hmacSha256(actualSalt, ikm);
  const out = new Uint8Array(length);
  let prev = new Uint8Array(0);
  let off = 0;
  let counter = 1;
  while (off < length) {
    prev = hmacSha256(prk, concatBytes(prev, info, new Uint8Array([counter++])));
    const take = Math.min(prev.length, length - off);
    out.set(prev.subarray(0, take), off);
    off += take;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pure-JS P-256 (secp256r1 / prime256v1) ECDH using 16 x 16-bit limbs
// Zero BigInt / WebAssembly / WebCrypto requirements (works on Hermes, JSC, ES2015)
// ---------------------------------------------------------------------------

type Fe = number[]; // 16 little-endian 16-bit limbs (0..65535)

function feFromBytes(b: Uint8Array): Fe {
  const out = new Array(16);
  for (let i = 0; i < 16; i++) {
    const idx = 31 - i * 2;
    out[i] = ((b[idx - 1] || 0) << 8) | (b[idx] || 0);
  }
  return out;
}

function feToBytes(a: Fe): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 16; i++) {
    const idx = 31 - i * 2;
    out[idx - 1] = (a[i] >>> 8) & 0xff;
    out[idx] = a[i] & 0xff;
  }
  return out;
}

function feFromHex(hex: string): Fe {
  return feFromBytes(hexToBytes(hex));
}

const P256_P = feFromHex("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
const P256_P_MINUS_2 = feFromHex("ffffffff00000001000000000000000000000000fffffffffffffffffffffffd");
const P256_N = feFromHex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const P256_GX = feFromHex("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296");
const P256_GY = feFromHex("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5");
const P256_ONE: Fe = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const P256_ZERO: Fe = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

function feIsZero(a: Fe): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== 0) return false;
  return true;
}

function feCmp(a: Fe, b: Fe): number {
  for (let i = 15; i >= 0; i--) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function feSubRaw(a: Fe, b: Fe): Fe {
  const out = new Array(16);
  let borrow = 0;
  for (let i = 0; i < 16; i++) {
    let v = a[i] - b[i] - borrow;
    if (v < 0) {
      v += 0x10000;
      borrow = 1;
    } else {
      borrow = 0;
    }
    out[i] = v;
  }
  return out;
}

function feAddMod(a: Fe, b: Fe, mod: Fe = P256_P): Fe {
  const out = new Array(16);
  let carry = 0;
  for (let i = 0; i < 16; i++) {
    const v = a[i] + b[i] + carry;
    out[i] = v & 0xffff;
    carry = v >>> 16;
  }
  if (carry || feCmp(out, mod) >= 0) {
    return feSubRaw(out, mod);
  }
  return out;
}

function feSubMod(a: Fe, b: Fe, mod: Fe = P256_P): Fe {
  if (feCmp(a, b) >= 0) {
    return feSubRaw(a, b);
  }
  const diff = new Array(16);
  let borrow = 0;
  for (let i = 0; i < 16; i++) {
    let v = a[i] - b[i] - borrow;
    if (v < 0) {
      v += 0x10000;
      borrow = 1;
    } else {
      borrow = 0;
    }
    diff[i] = v;
  }
  // Add mod back (result fits in 16 limbs because a < b < mod)
  let carry = 0;
  for (let i = 0; i < 16; i++) {
    const v = diff[i] + mod[i] + carry;
    diff[i] = v & 0xffff;
    carry = v >>> 16;
  }
  return diff;
}

// Fast P-256 reduction using FIPS 186-4 32-bit word form (exact for 512-bit product)
function feModP256(prod32: number[]): Fe {
  // Pack 32 x 16-bit limbs into 16 x 32-bit words c[0..15]
  const c = new Array(16);
  for (let i = 0; i < 16; i++) {
    c[i] = (prod32[i * 2] + prod32[i * 2 + 1] * 0x10000) >>> 0;
  }
  // Build signed 32-bit accumulators r[0..7] from NIST P-256 reduction identity:
  // T + 2*S1 + 2*S2 + S3 + S4 - D1 - D2 - D3 - D4 (mod p)
  const r = new Array(8);
  r[0] = c[0] + c[8] + c[9] - c[11] - c[12] - c[13] - c[14];
  r[1] = c[1] + c[9] + c[10] - c[12] - c[13] - c[14] - c[15];
  r[2] = c[2] + c[10] + c[11] - c[13] - c[14] - c[15];
  r[3] = c[3] - c[8] - c[9] + 2 * c[11] + 2 * c[12] + c[13] - c[15];
  r[4] = c[4] - c[9] - c[10] + 2 * c[12] + 2 * c[13] + c[14];
  r[5] = c[5] - c[10] - c[11] + 2 * c[13] + 2 * c[14] + c[15];
  r[6] = c[6] - c[8] - c[9] + c[13] + 3 * c[14] + 2 * c[15];
  r[7] = c[7] + c[8] - c[10] - c[11] - c[12] - c[13] + 3 * c[15];

  // Propagate carries using floor division by 2^32 (safe since |r[i]| < 2^36 << 2^53)
  const TWO32 = 0x100000000;
  let finalCarry = 0;
  for (let pass = 0; pass < 8; pass++) {
    let carry = 0;
    for (let i = 0; i < 8; i++) {
      const v = r[i] + carry;
      carry = Math.floor(v / TWO32);
      r[i] = v - carry * TWO32;
    }
    if (carry === 0) {
      finalCarry = 0;
      break;
    }
    finalCarry = carry;
    // 2^256 ≡ 2^224 - 2^192 - 2^96 + 1 (mod p)
    r[0] += carry;
    r[3] -= carry;
    r[6] -= carry;
    r[7] += carry;
  }

  const out = new Array(16);
  for (let i = 0; i < 8; i++) {
    out[i * 2] = r[i] & 0xffff;
    out[i * 2 + 1] = Math.floor(r[i] / 0x10000) & 0xffff;
  }
  while (finalCarry < 0) {
    let cr = 0;
    for (let i = 0; i < 16; i++) {
      const v = out[i] + P256_P[i] + cr;
      out[i] = v & 0xffff;
      cr = v >>> 16;
    }
    finalCarry += cr;
  }
  while (feCmp(out, P256_P) >= 0) {
    const sub = feSubRaw(out, P256_P);
    for (let i = 0; i < 16; i++) out[i] = sub[i];
  }
  return out;
}

function feMul(a: Fe, b: Fe): Fe {
  const prod = new Array(32);
  for (let i = 0; i < 32; i++) prod[i] = 0;
  for (let i = 0; i < 16; i++) {
    const ai = a[i];
    if (ai === 0) continue;
    for (let j = 0; j < 16; j++) {
      prod[i + j] += ai * b[j];
    }
  }
  let carry = 0;
  for (let i = 0; i < 32; i++) {
    const v = prod[i] + carry;
    prod[i] = v & 0xffff;
    carry = Math.floor(v / 0x10000);
  }
  return feModP256(prod);
}

function feSqr(a: Fe): Fe {
  return feMul(a, a);
}

function fePow(base: Fe, exp: Fe): Fe {
  let result = P256_ONE.slice();
  let cur = base.slice();
  for (let i = 0; i < 16; i++) {
    const word = exp[i];
    for (let bit = 0; bit < 16; bit++) {
      if ((word >>> bit) & 1) {
        result = feMul(result, cur);
      }
      cur = feSqr(cur);
    }
  }
  return result;
}

function feInv(a: Fe): Fe {
  return fePow(a, P256_P_MINUS_2);
}

interface JacPoint {
  x: Fe;
  y: Fe;
  z: Fe;
}

const JAC_INF: JacPoint = { x: P256_ONE, y: P256_ONE, z: P256_ZERO };

function jacDouble(p: JacPoint): JacPoint {
  if (feIsZero(p.z) || feIsZero(p.y)) return JAC_INF;
  // Standard Jacobian doubling for a = -3 (P-256)
  const delta = feSqr(p.z);
  const gamma = feSqr(p.y);
  const beta = feMul(p.x, gamma);
  const alpha1 = feSubMod(p.x, delta);
  const alpha2 = feAddMod(p.x, delta);
  let alpha = feMul(alpha1, alpha2);
  alpha = feAddMod(feAddMod(alpha, alpha), alpha); // 3*(x^2 - z^4)
  const x3_1 = feSqr(alpha);
  let eightBeta = feAddMod(beta, beta);
  eightBeta = feAddMod(eightBeta, eightBeta);
  eightBeta = feAddMod(eightBeta, eightBeta);
  const x3 = feSubMod(x3_1, eightBeta);
  const yz = feAddMod(p.y, p.z);
  const z3 = feSubMod(feSubMod(feSqr(yz), gamma), delta);
  const fourBeta = feAddMod(feAddMod(beta, beta), feAddMod(beta, beta));
  const gammaSqr = feSqr(gamma);
  let eightGammaSqr = feAddMod(gammaSqr, gammaSqr);
  eightGammaSqr = feAddMod(eightGammaSqr, eightGammaSqr);
  eightGammaSqr = feAddMod(eightGammaSqr, eightGammaSqr);
  const y3 = feSubMod(feMul(alpha, feSubMod(fourBeta, x3)), eightGammaSqr);
  return { x: x3, y: y3, z: z3 };
}

function jacAddAffine(p: JacPoint, qx: Fe, qy: Fe): JacPoint {
  if (feIsZero(p.z)) {
    return { x: qx.slice(), y: qy.slice(), z: P256_ONE.slice() };
  }
  const z1z1 = feSqr(p.z);
  const u2 = feMul(qx, z1z1);
  const s2 = feMul(qy, feMul(p.z, z1z1));
  const h = feSubMod(u2, p.x);
  const r = feSubMod(s2, p.y);
  if (feIsZero(h)) {
    if (feIsZero(r)) {
      return jacDouble(p);
    }
    return JAC_INF;
  }
  const hh = feSqr(h);
  const hhh = feMul(h, hh);
  const u1hh = feMul(p.x, hh);
  const x3 = feSubMod(feSubMod(feSqr(r), hhh), feAddMod(u1hh, u1hh));
  const y3 = feSubMod(feMul(r, feSubMod(u1hh, x3)), feMul(p.y, hhh));
  const z3 = feMul(p.z, h);
  return { x: x3, y: y3, z: z3 };
}

function p256ScalarMul(k: Fe, qx: Fe, qy: Fe): { x: Fe; y: Fe } {
  let acc: JacPoint = JAC_INF;
  for (let i = 15; i >= 0; i--) {
    const word = k[i];
    for (let bit = 15; bit >= 0; bit--) {
      acc = jacDouble(acc);
      if ((word >>> bit) & 1) {
        acc = jacAddAffine(acc, qx, qy);
      }
    }
  }
  if (feIsZero(acc.z)) {
    throw new Error("P-256 point at infinity");
  }
  const zInv = feInv(acc.z);
  const zInv2 = feSqr(zInv);
  const zInv3 = feMul(zInv2, zInv);
  return {
    x: feMul(acc.x, zInv2),
    y: feMul(acc.y, zInv3),
  };
}

function deriveEphemeralScalar(rand32: Uint8Array): Fe {
  const prefix = utf8Encode("lumen-gate-v2|ephemeral|");
  const counter = new Uint8Array(4);
  for (let c = 0; c < 16; c++) {
    counter[0] = (c >>> 24) & 0xff;
    counter[1] = (c >>> 16) & 0xff;
    counter[2] = (c >>> 8) & 0xff;
    counter[3] = c & 0xff;
    const candidate = feFromBytes(sha256(concatBytes(prefix, rand32, counter)));
    if (!feIsZero(candidate) && feCmp(candidate, P256_N) < 0) {
      return candidate;
    }
  }
  return P256_ONE.slice();
}

// ---------------------------------------------------------------------------
// Pure-JS AES-256-GCM encrypt & decrypt
// ---------------------------------------------------------------------------

const AES_SBOX: Uint8Array = (() => {
  function mul(a: number, b: number): number {
    let r = 0;
    while (b) {
      if (b & 1) r ^= a;
      a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
      b >>= 1;
    }
    return r;
  }
  function inv(a: number): number {
    if (a === 0) return 0;
    for (let i = 1; i < 256; i++) if (mul(a, i) === 1) return i;
    return 0;
  }
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const v = inv(i);
    s[i] =
      (v ^
        ((v << 1) | (v >> 7)) ^
        ((v << 2) | (v >> 6)) ^
        ((v << 3) | (v >> 5)) ^
        ((v << 4) | (v >> 4)) ^
        0x63) &
      0xff;
  }
  return s;
})();
const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36, 0x6c, 0xd8, 0xab, 0x4d];

function aes256ExpandKey(key: Uint8Array): Uint8Array {
  const Nk = 8;
  const Nr = 14;
  const w = new Uint8Array(16 * (Nr + 1));
  w.set(key);
  for (let i = Nk; i < 4 * (Nr + 1); i++) {
    let t = [w[4 * (i - 1)], w[4 * (i - 1) + 1], w[4 * (i - 1) + 2], w[4 * (i - 1) + 3]];
    if (i % Nk === 0) {
      t = [AES_SBOX[t[1]] ^ AES_RCON[i / Nk - 1], AES_SBOX[t[2]], AES_SBOX[t[3]], AES_SBOX[t[0]]];
    } else if (i % Nk === 4) {
      t = [AES_SBOX[t[0]], AES_SBOX[t[1]], AES_SBOX[t[2]], AES_SBOX[t[3]]];
    }
    for (let j = 0; j < 4; j++) w[4 * i + j] = w[4 * (i - Nk) + j] ^ t[j];
  }
  return w;
}

function aesEncryptBlock(w: Uint8Array, input: Uint8Array): Uint8Array {
  const Nr = 14;
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i] ^ w[i];
  const mul2 = (a: number) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
  function subBytes() {
    for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
  }
  function shiftRows() {
    const t = new Uint8Array(16);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) t[r + 4 * c] = s[r + 4 * ((c + r) % 4)];
    s.set(t);
  }
  function mixColumns() {
    for (let c = 0; c < 4; c++) {
      const a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
      const x0 = mul2(a0), x1 = mul2(a1), x2 = mul2(a2), x3 = mul2(a3);
      s[4 * c] = x0 ^ (x1 ^ a1) ^ a2 ^ a3;
      s[4 * c + 1] = a0 ^ x1 ^ (x2 ^ a2) ^ a3;
      s[4 * c + 2] = a0 ^ a1 ^ x2 ^ (x3 ^ a3);
      s[4 * c + 3] = (x0 ^ a0) ^ a1 ^ a2 ^ x3;
    }
  }
  function addRound(r: number) {
    for (let i = 0; i < 16; i++) s[i] ^= w[16 * r + i];
  }
  for (let round = 1; round < Nr; round++) {
    subBytes();
    shiftRows();
    mixColumns();
    addRound(round);
  }
  subBytes();
  shiftRows();
  addRound(Nr);
  return s;
}

function ghash(H: Uint8Array, data: Uint8Array): Uint8Array {
  const x = new Uint8Array(16);
  for (let off = 0; off < data.length; off += 16) {
    for (let j = 0; j < 16; j++) x[j] ^= data[off + j];
    const z = new Uint8Array(16);
    const v = new Uint8Array(x);
    for (let i = 0; i < 128; i++) {
      if ((H[i >> 3] >> (7 - (i & 7))) & 1) {
        for (let j = 0; j < 16; j++) z[j] ^= v[j];
      }
      const lsb = v[15] & 1;
      for (let j = 15; j > 0; j--) v[j] = ((v[j] >> 1) | ((v[j - 1] & 1) << 7)) & 0xff;
      v[0] >>= 1;
      if (lsb) v[0] ^= 0xe1;
    }
    x.set(z);
  }
  return x;
}

function pad16(b: Uint8Array): Uint8Array {
  if (b.length % 16 === 0) return b;
  const out = new Uint8Array(b.length + (16 - (b.length % 16)));
  out.set(b);
  return out;
}

function gcmTag(w: Uint8Array, H: Uint8Array, J0: Uint8Array, ct: Uint8Array, aad: Uint8Array): Uint8Array {
  const aadP = pad16(aad);
  const ctP = pad16(ct);
  const ghData = new Uint8Array(aadP.length + ctP.length + 16);
  ghData.set(aadP, 0);
  ghData.set(ctP, aadP.length);
  const dv = new DataView(ghData.buffer);
  dv.setUint32(ghData.length - 16, 0);
  dv.setUint32(ghData.length - 12, aad.length * 8);
  dv.setUint32(ghData.length - 8, 0);
  dv.setUint32(ghData.length - 4, ct.length * 8);
  const S = ghash(H, ghData);
  const EJ0 = aesEncryptBlock(w, J0);
  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i++) tag[i] = S[i] ^ EJ0[i];
  return tag;
}

function aesGcmCtr(w: Uint8Array, J0: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  const counter = new Uint8Array(J0);
  for (let off = 0; off < input.length; off += 16) {
    let c =
      ((counter[12] << 24) | (counter[13] << 16) | (counter[14] << 8) | counter[15]) >>> 0;
    c = (c + 1) >>> 0;
    counter[12] = (c >> 24) & 0xff;
    counter[13] = (c >> 16) & 0xff;
    counter[14] = (c >> 8) & 0xff;
    counter[15] = c & 0xff;
    const ks = aesEncryptBlock(w, counter);
    const n = Math.min(16, input.length - off);
    for (let j = 0; j < n; j++) out[off + j] = input[off + j] ^ ks[j];
  }
  return out;
}

function aesGcmEncrypt(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array
): Uint8Array {
  const w = aes256ExpandKey(key);
  const H = aesEncryptBlock(w, new Uint8Array(16));
  const J0 = new Uint8Array(16);
  J0.set(iv.subarray(0, 12));
  J0[15] = 1;
  const ct = aesGcmCtr(w, J0, plaintext);
  const tag = gcmTag(w, H, J0, ct, aad);
  return concatBytes(ct, tag);
}

function aesGcmDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertextWithTag: Uint8Array,
  aad: Uint8Array
): Uint8Array {
  if (ciphertextWithTag.length < 16) throw new Error("ciphertext too short");
  const w = aes256ExpandKey(key);
  const H = aesEncryptBlock(w, new Uint8Array(16));
  const J0 = new Uint8Array(16);
  J0.set(iv.subarray(0, 12));
  J0[15] = 1;
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tagGiven = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const tagExpected = gcmTag(w, H, J0, ct, aad);
  for (let i = 0; i < 16; i++) {
    if (tagExpected[i] !== tagGiven[i]) throw new Error("GCM tag mismatch");
  }
  return aesGcmCtr(w, J0, ct);
}

// ---------------------------------------------------------------------------
// lumen-gate-v2 protocol (100% pure JS primary; crush.wasm fallback if needed)
//   reqAad  = "lumen-gate-v2" || 0x00 0x01 0x02 || ephPub(65)
//   respAad = "lumen-gate-v2" || 0x00 || header(67)
//   c2s/s2c = HKDF-SHA256(ikm=ECDH(d, serverPub), salt=ephPub, info="lumen-gate-v2|c2s" / "|s2c", len=32)
//   body    = 0x02 0x02 || ephPub(65) || iv(12) || AES-256-GCM(c2s, iv, reqAad, pt)
// ---------------------------------------------------------------------------

function getServerPub(): Uint8Array {
  if (!cachedServerPub) {
    cachedServerPub = hexToBytes(GATEWAY_SERVER_PUB_HEX);
  }
  return cachedServerPub;
}

function sealGatewayRequestPureJs(
  plaintext: Uint8Array,
  rand?: Uint8Array
): { respKey: Uint8Array; body: Uint8Array } {
  const r = rand && rand.length === 44 ? rand : randomBytes(44);
  const serverPub = getServerPub();
  const sx = feFromBytes(serverPub.subarray(1, 33));
  const sy = feFromBytes(serverPub.subarray(33, 65));

  const d = deriveEphemeralScalar(r.subarray(0, 32));
  const ephPoint = p256ScalarMul(d, P256_GX, P256_GY);
  const ephPub = concatBytes(
    new Uint8Array([0x04]),
    feToBytes(ephPoint.x),
    feToBytes(ephPoint.y)
  );
  const sharedPoint = p256ScalarMul(d, sx, sy);
  const shared = feToBytes(sharedPoint.x);

  const c2s = hkdfSha256(shared, ephPub, utf8Encode("lumen-gate-v2|c2s"), 32);
  const s2c = hkdfSha256(shared, ephPub, utf8Encode("lumen-gate-v2|s2c"), 32);
  const header = concatBytes(new Uint8Array([0x02, 0x02]), ephPub);
  const iv = r.subarray(32, 44);
  const reqAad = concatBytes(
    utf8Encode("lumen-gate-v2"),
    new Uint8Array([0x00, 0x01, 0x02]),
    ephPub
  );
  const ctTag = aesGcmEncrypt(c2s, iv, plaintext, reqAad);
  return {
    respKey: s2c,
    body: concatBytes(header, iv, ctTag),
  };
}

async function getWasmInstance(
  axios: any,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<any> {
  if (typeof WebAssembly === "undefined") {
    throw new Error("WebAssembly unavailable");
  }
  if (!cachedWasmBytes) {
    const res = await axios.get(`${WING_API}/crush.wasm`, {
      headers,
      responseType: "arraybuffer",
      timeout: 15000,
      signal,
    });
    cachedWasmBytes = toUint8Array(res.data);
    if (!cachedWasmBytes.length) throw new Error("empty crush.wasm");
  }
  const bytes = cachedWasmBytes;
  if (typeof WebAssembly.instantiate === "function") {
    const out: any = await WebAssembly.instantiate(bytes, {});
    return out.instance || out;
  }
  const mod = await (WebAssembly as any).compile(bytes);
  return new (WebAssembly as any).Instance(mod, {});
}

function sealGatewayRequestWasm(
  instance: any,
  plaintext: Uint8Array
): { respKey: Uint8Array; body: Uint8Array } {
  const { alloc, dealloc, seal_request, memory } = instance.exports;
  const rand = randomBytes(44);
  const inPtr = alloc(plaintext.length);
  const midPtr = alloc(44);
  const outCap = plaintext.length + 1024;
  const outPtr = alloc(outCap);
  try {
    let mem = new Uint8Array(memory.buffer);
    mem.set(plaintext, inPtr);
    mem.set(rand, midPtr);
    const outLen = seal_request(inPtr, plaintext.length, midPtr, 44, outPtr, outCap);
    if (!outLen || outLen <= 98 + 67) {
      throw new Error(`seal_request failed (${outLen})`);
    }
    mem = new Uint8Array(memory.buffer);
    const out = mem.slice(outPtr, outPtr + outLen);
    const body = out.slice(98);
    if (body[0] !== 0x02 || body[1] !== 0x02 || body[2] !== 0x04) {
      throw new Error("unexpected sealed body");
    }
    return { respKey: out.slice(0, 32), body };
  } finally {
    try {
      dealloc(inPtr, plaintext.length);
      dealloc(midPtr, 44);
      dealloc(outPtr, outCap);
    } catch {}
  }
}

async function postSealedGateway(
  axios: any,
  headers: Record<string, string>,
  sealed: { respKey: Uint8Array; body: Uint8Array },
  signal?: AbortSignal
): Promise<any> {
  const res = await axios({
    url: `${WING_API}/g`,
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain;charset=UTF-8" },
    data: sealed.body,
    responseType: "arraybuffer",
    timeout: 15000,
    signal,
  });
  const resBytes = toUint8Array(res.data);
  if (resBytes.length <= 12 + 16) throw new Error("short gateway response");
  const iv = resBytes.slice(0, 12);
  const ctTag = resBytes.slice(12);
  const aad = new Uint8Array(14 + 67);
  aad.set(utf8Encode("lumen-gate-v2"), 0);
  aad[13] = 0;
  aad.set(sealed.body.subarray(0, 67), 14);
  const plain = aesGcmDecrypt(sealed.respKey, iv, ctTag, aad);
  return JSON.parse(utf8Decode(plain));
}

async function resolveViaGateway({
  axios,
  headers,
  serverName,
  mediaKind,
  payload,
  signal,
}: {
  axios: any;
  headers: Record<string, string>;
  serverName: string;
  mediaKind: "movie" | "series";
  payload: Record<string, string>;
  signal?: AbortSignal;
}): Promise<any> {
  const plaintext = utf8Encode(
    JSON.stringify({ path: `/${serverName}/${mediaKind}`, payload })
  );
  // Primary: pure-JS sealer (works on Android Hermes / iOS JSC / Web / Desktop without WebAssembly)
  try {
    const sealed = sealGatewayRequestPureJs(plaintext);
    return await postSealedGateway(axios, headers, sealed, signal);
  } catch (err) {
    if (signal?.aborted || typeof WebAssembly === "undefined") {
      throw err;
    }
    // Secondary fallback if the gateway ever rotates its embedded key
    const instance = await getWasmInstance(axios, headers, signal);
    const sealed = sealGatewayRequestWasm(instance, plaintext);
    return await postSealedGateway(axios, headers, sealed, signal);
  }
}

// ---------------------------------------------------------------------------

function mapCaption(c: any): TextTracks[number] | null {
  const uri = c?.url || c?.file;
  if (!uri) return null;
  const langRaw = c.language || c.lang || c.id || "en";
  return {
    title: c.display || c.label || c.language || c.lang || c.id || "Subtitle",
    language: String(langRaw).slice(0, 2).toLowerCase(),
    type:
      c.type === "vtt" || String(uri).endsWith(".vtt")
        ? "text/vtt"
        : "application/x-subrip",
    uri: String(uri),
  };
}

function curateSubtitles(
  inlineCaptions: TextTracks,
  externalSubtitles: TextTracks
): TextTracks {
  const seenSubs = new Set<string>();
  const result: TextTracks = [];

  // Always keep inline stream captions first (native/synced VTTs)
  for (const s of inlineCaptions) {
    if (s.uri && !seenSubs.has(s.uri)) {
      seenSubs.add(s.uri);
      result.push(s);
    }
  }

  // Sort external subtitles so preferred languages appear first, cap per language & total
  const langRank = (lang: string): number => {
    const idx = PREFERRED_SUB_LANGS.indexOf(lang);
    return idx >= 0 ? idx : PREFERRED_SUB_LANGS.length;
  };
  const sortedExt = externalSubtitles
    .slice()
    .sort((a, b) => langRank(a.language) - langRank(b.language));

  const perLangCount: Record<string, number> = {};
  for (const s of sortedExt) {
    if (result.length >= MAX_SUBTITLES_PER_STREAM) break;
    if (!s.uri || seenSubs.has(s.uri)) continue;
    const count = perLangCount[s.language] || 0;
    if (count >= MAX_EXTERNAL_SUBS_PER_LANG) continue;
    perLangCount[s.language] = count + 1;
    seenSubs.add(s.uri);
    result.push(s);
  }

  return result;
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Server timeout"));
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

export async function extractCinejoyStreams({
  tmdbId,
  imdbId,
  title,
  year,
  season,
  episode,
  type,
  providerContext,
  signal,
}: {
  tmdbId: string;
  imdbId?: string;
  title?: string;
  year?: string;
  season?: number | string;
  episode?: number | string;
  type: string;
  providerContext: ProviderContext;
  signal?: AbortSignal;
}): Promise<Stream[]> {
  const { axios, commonHeaders } = providerContext;
  const isMovie = type === "movie";
  const mediaKind: "movie" | "series" = isMovie ? "movie" : "series";

  if (!tmdbId) return [];

  const watchPath = `/watch/${isMovie ? "movie" : "tv"}/${tmdbId}${
    isMovie ? "" : `/${season || 1}/${episode || 1}`
  }`;

  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Origin: CINEJOY_ORIGIN,
    Referer: `${CINEJOY_ORIGIN}${watchPath}`,
    ...(commonHeaders || {}),
  };

  try {
    if (Date.now() - lastServerFetchTime > 300000) {
      try {
        const sRes = await axios.get(`${WING_API}/servers`, {
          headers,
          timeout: 8000,
          signal,
        });
        const list = Array.isArray(sRes.data)
          ? sRes.data
          : sRes.data?.servers;
        if (Array.isArray(list) && list.length) {
          const available = list.filter(
            (s: any) => s && s.name && s.status !== "offline"
          );
          if (available.length) {
            cachedServers = available;
            lastServerFetchTime = Date.now();
          }
        }
      } catch {}
    }

    const subPromise = (async (): Promise<TextTracks> => {
      try {
        const subUrl = `https://subs.wing.st/subtitles?tmdb=${tmdbId}${
          isMovie ? "" : `&season=${season || 1}&episode=${episode || 1}`
        }`;
        const subRes = await axios.get(subUrl, { headers, timeout: 8000, signal });
        const rawList = Array.isArray(subRes.data)
          ? subRes.data
          : Array.isArray(subRes.data?.subtitles)
          ? subRes.data.subtitles
          : [];
        return rawList
          .map(mapCaption)
          .filter((s: TextTracks[number] | null): s is TextTracks[number] =>
            Boolean(s)
          );
      } catch {
        return [];
      }
    })();

    const activeServers = (cachedServers || []).filter(
      (s) => s && s.name && s.status !== "offline"
    );

    const externalSubtitles = await subPromise;
    const streamHeaders = {
      Referer: `${CINEJOY_ORIGIN}/`,
      Origin: CINEJOY_ORIGIN,
      "User-Agent": headers["User-Agent"],
    };

    const payload: Record<string, string> = { tmdb: String(tmdbId) };
    if (!isMovie) {
      payload.season = String(season || 1);
      payload.episode = String(episode || 1);
    }
    if (imdbId) payload.imdb = String(imdbId);
    if (year) payload.year = String(year);
    if (title) payload.title = String(title);

    const streams: Stream[] = [];
    const seenLinks = new Set<string>();

    const tasks = activeServers.map(async (srv) => {
      try {
        const json = await raceWithTimeout(
          resolveViaGateway({
            axios,
            headers,
            serverName: srv.name,
            mediaKind,
            payload,
            signal,
          }),
          40000,
          signal
        );
        const entries = Array.isArray(json?.data?.stream) ? json.data.stream : [];
        for (const entry of entries) {
          const playlist = entry?.playlist || entry?.url;
          if (!playlist) continue;
          const streamUrl = String(playlist);
          if (seenLinks.has(streamUrl)) continue;

          const streamType =
            entry.type === "hls" || streamUrl.includes(".m3u8")
              ? "m3u8"
              : entry.type || "mp4";

          if (streamType === "m3u8") {
            try {
              const playlistRes = await axios.get(streamUrl, {
                headers: streamHeaders,
                timeout: 8000,
                signal,
              });
              const text =
                typeof playlistRes.data === "string"
                  ? playlistRes.data
                  : utf8Decode(toUint8Array(playlistRes.data));
              if (!text.trimStart().startsWith("#EXTM3U")) {
                continue;
              }
            } catch {
              // Inconclusive check (network) - keep the stream, gateway validated it.
            }
          }

          if (seenLinks.has(streamUrl)) continue;
          seenLinks.add(streamUrl);

          const inlineCaptions = Array.isArray(entry.captions)
            ? entry.captions
                .map(mapCaption)
                .filter(
                  (s: TextTracks[number] | null): s is TextTracks[number] =>
                    Boolean(s)
                )
            : [];
          const subtitles = curateSubtitles(inlineCaptions, externalSubtitles);

          streams.push({
            server: `Cinejoy - ${srv.name}${srv["4k"] ? " (4K)" : ""}`,
            link: streamUrl,
            type: streamType,
            quality: srv["4k"] ? "2160" : "1080",
            subtitles: subtitles.length ? subtitles : undefined,
            headers: streamHeaders,
          });
        }
      } catch {
        // Skip server if unavailable or timed out
      }
    });

    await Promise.allSettled(tasks);
    return streams;
  } catch (err) {
    console.log("extractCinejoyStreams error:", err);
    return [];
  }
}

export const getStream = async function ({
  link,
  type,
  signal,
  providerContext,
  isDownload,
}: {
  link: string;
  type: string;
  signal?: AbortSignal;
  providerContext: ProviderContext;
  isDownload?: boolean;
}): Promise<Stream[]> {
  try {
    let payload: any = {};
    try {
      payload = JSON.parse(link);
    } catch {
      payload = { tmdbId: link };
    }
    const streamType =
      payload.type === "series" || payload.type === "tv"
        ? "series"
        : payload.type === "movie"
          ? "movie"
          : type === "series"
            ? "series"
            : "movie";
    const streams = await extractCinejoyStreams({
      tmdbId: String(payload.tmdbId ?? payload.id ?? ""),
      imdbId: payload.imdbId || "",
      title: payload.title || "",
      year: payload.year ? String(payload.year) : "",
      season: payload.season,
      episode: payload.episode,
      type: streamType,
      providerContext,
      signal,
    });
    if (isDownload) {
      return streams.filter((stream) => !stream.drm);
    }
    return streams;
  } catch (err) {
    console.error("Cinejoy getStream error:", err);
    return [];
  }
};
