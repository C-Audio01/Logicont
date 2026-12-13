/**
 * Pure TypeScript Audio Header Sample Rate Detector & Lossless WAV / FLAC Encoders
 *
 * - WAV: 16-bit PCM (TPDF dither), 24-bit PCM (TPDF dither), 32-bit IEEE Float (tag 3 + fact chunk)
 * - FLAC: RFC 9639 lossless encoder (16-bit & 24-bit) with:
 *   - Exact streaming MD5 signature of interleaved signed little-endian PCM
 *   - Frame-level optimal Independent L/R vs Mid-Side stereo decorrelation
 *   - Subframe-level optimal CONSTANT / FIXED (order 0..4) + Partitioned Rice/Rice2 / VERBATIM coding
 *   - Standard CRC-8 frame header & CRC-16 frame footer
 */

import { tryHostSaveBinaryFile } from '../bridge/hostBridge';

// ============================================================================
// Native Audio File Sample Rate Detection (without live AudioContext resampling)
// ============================================================================

export function detectAudioFileSampleRate(arrayBuffer: ArrayBuffer): number | null {
  if (arrayBuffer.byteLength < 12) return null;
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // 1. WAV (RIFF....WAVE)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const id0 = bytes[offset];
      const id1 = bytes[offset + 1];
      const id2 = bytes[offset + 2];
      const id3 = bytes[offset + 3];
      const size = view.getUint32(offset + 4, true);
      // 'fmt '
      if (id0 === 0x66 && id1 === 0x6d && id2 === 0x74 && id3 === 0x20 && offset + 16 <= bytes.length) {
        const sr = view.getUint32(offset + 12, true);
        if (sr >= 8000 && sr <= 384000) return sr;
      }
      offset += 8 + size + (size & 1);
    }
  }

  // 2. FLAC (fLaC + STREAMINFO)
  if (
    bytes.length >= 26 &&
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43
  ) {
    const blockType = bytes[4] & 0x7f;
    if (blockType === 0) {
      // STREAMINFO payload starts at byte 8; sampleRate is 20 bits at payload offset 10 (byte 18..20)
      const sr = (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >>> 4);
      if (sr >= 8000 && sr <= 384000) return sr;
    }
  }

  // 3. Ogg (Vorbis / Opus / FLAC-in-Ogg)
  if (
    bytes.length >= 44 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    const scanMax = Math.min(bytes.length - 16, 256);
    for (let i = 26; i < scanMax; i++) {
      // '\x01vorbis'
      if (
        bytes[i] === 0x01 &&
        bytes[i + 1] === 0x76 &&
        bytes[i + 2] === 0x6f &&
        bytes[i + 3] === 0x72 &&
        bytes[i + 4] === 0x62 &&
        bytes[i + 5] === 0x69 &&
        bytes[i + 6] === 0x73 &&
        i + 16 <= bytes.length
      ) {
        const sr = view.getUint32(i + 12, true);
        if (sr >= 8000 && sr <= 384000) return sr;
      }
      // 'OpusHead' -> Opus always decodes at 48 kHz
      if (
        bytes[i] === 0x4f &&
        bytes[i + 1] === 0x70 &&
        bytes[i + 2] === 0x75 &&
        bytes[i + 3] === 0x73 &&
        bytes[i + 4] === 0x48 &&
        bytes[i + 5] === 0x65 &&
        bytes[i + 6] === 0x61 &&
        bytes[i + 7] === 0x64
      ) {
        return 48000;
      }
    }
  }

  // 4. AIFF / AIFC (FORM....AIFF / AIFC)
  if (
    bytes.length >= 38 &&
    bytes[0] === 0x46 &&
    bytes[1] === 0x4f &&
    bytes[2] === 0x52 &&
    bytes[3] === 0x4d &&
    bytes[8] === 0x41 &&
    bytes[9] === 0x49 &&
    bytes[10] === 0x46
  ) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const size = view.getUint32(offset + 4, false);
      // 'COMM'
      if (
        bytes[offset] === 0x43 &&
        bytes[offset + 1] === 0x4f &&
        bytes[offset + 2] === 0x4d &&
        bytes[offset + 3] === 0x4d &&
        offset + 26 <= bytes.length
      ) {
        // IEEE 754 80-bit extended float at offset + 16
        const exp = ((bytes[offset + 16] & 0x7f) << 8) | bytes[offset + 17];
        const mantHi = view.getUint32(offset + 18, false);
        const sr = Math.round(mantHi * Math.pow(2, exp - 16383 - 31));
        if (sr >= 8000 && sr <= 384000) return sr;
      }
      offset += 8 + size + (size & 1);
    }
  }

  // 5. MP3 (skip ID3v2 tag if present, then read MPEG frame header)
  let mp3Off = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33 && bytes.length >= 10) {
    const tagSize =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    mp3Off = 10 + tagSize;
  }
  const mp3ScanEnd = Math.min(bytes.length - 4, mp3Off + 4096);
  const mp3Rates: Record<number, number[]> = {
    3: [44100, 48000, 32000], // MPEG 1
    2: [22050, 24000, 16000], // MPEG 2
    0: [11025, 12000, 8000], // MPEG 2.5
  };
  for (let i = mp3Off; i < mp3ScanEnd; i++) {
    if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0) {
      const ver = (bytes[i + 1] >>> 3) & 0x03;
      const layer = (bytes[i + 1] >>> 1) & 0x03;
      const srIdx = (bytes[i + 2] >>> 2) & 0x03;
      if (ver !== 1 && layer !== 0 && srIdx < 3) {
        const sr = mp3Rates[ver]?.[srIdx];
        if (sr) return sr;
      }
    }
  }

  return null;
}

// ============================================================================
// WAV Encoder (16-bit PCM, 24-bit PCM, 32-bit IEEE Float)
// ============================================================================

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeTpdfPrng(seed = 0x9e3779b9): () => number {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return () => next() - next(); // Triangular PDF in (-1, +1)
}

export async function encodeWav(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24 | 32,
  onProgress?: (pct: number) => void
): Promise<Uint8Array> {
  const numChannels = Math.max(1, channels.length);
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;

  const isFloat = bitDepth === 32;
  // Standard 44-byte header for PCM; 58-byte header (fmt 18 + fact 12) for IEEE float
  const fmtChunkSize = isFloat ? 18 : 16;
  const factChunkTotal = isFloat ? 12 : 0;
  const headerSize = 12 + (8 + fmtChunkSize) + factChunkTotal + 8;
  const totalSize = headerSize + dataSize;

  const buffer = new ArrayBuffer(totalSize);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  let p = 0;
  writeStr(p, 'RIFF'); p += 4;
  view.setUint32(p, totalSize - 8, true); p += 4;
  writeStr(p, 'WAVE'); p += 4;

  // fmt chunk
  writeStr(p, 'fmt '); p += 4;
  view.setUint32(p, fmtChunkSize, true); p += 4;
  view.setUint16(p, isFloat ? 3 : 1, true); p += 2; // 3 = IEEE_FLOAT, 1 = PCM
  view.setUint16(p, numChannels, true); p += 2;
  view.setUint32(p, sampleRate, true); p += 4;
  view.setUint32(p, byteRate, true); p += 4;
  view.setUint16(p, blockAlign, true); p += 2;
  view.setUint16(p, bitDepth, true); p += 2;
  if (isFloat) {
    view.setUint16(p, 0, true); p += 2; // cbSize = 0
    // fact chunk (required by WAVE specification for non-PCM formats)
    writeStr(p, 'fact'); p += 4;
    view.setUint32(p, 4, true); p += 4;
    view.setUint32(p, numFrames, true); p += 4;
  }

  // data chunk
  writeStr(p, 'data'); p += 4;
  view.setUint32(p, dataSize, true); p += 4;

  const tpdf = makeTpdfPrng();
  const chunkFrames = 65536;

  if (bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const s = channels[ch][i];
        view.setFloat32(p, Number.isFinite(s) ? s : 0, true);
        p += 4;
      }
      if ((i & (chunkFrames - 1)) === chunkFrames - 1) {
        onProgress?.(Math.min(99, Math.round((i / numFrames) * 100)));
        await yieldToEventLoop();
      }
    }
  } else if (bitDepth === 24) {
    const scale = 8388608;
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        let s = channels[ch][i];
        if (!Number.isFinite(s)) s = 0;
        const clamped = s < -1 ? -1 : s > 1 ? 1 : s;
        let q = Math.round(clamped * scale + tpdf());
        if (q < -8388608) q = -8388608;
        else if (q > 8388607) q = 8388607;
        out[p] = q & 0xff;
        out[p + 1] = (q >>> 8) & 0xff;
        out[p + 2] = (q >>> 16) & 0xff;
        p += 3;
      }
      if ((i & (chunkFrames - 1)) === chunkFrames - 1) {
        onProgress?.(Math.min(99, Math.round((i / numFrames) * 100)));
        await yieldToEventLoop();
      }
    }
  } else {
    // 16-bit PCM
    const scale = 32768;
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        let s = channels[ch][i];
        if (!Number.isFinite(s)) s = 0;
        const clamped = s < -1 ? -1 : s > 1 ? 1 : s;
        let q = Math.round(clamped * scale + tpdf());
        if (q < -32768) q = -32768;
        else if (q > 32767) q = 32767;
        out[p] = q & 0xff;
        out[p + 1] = (q >>> 8) & 0xff;
        p += 2;
      }
      if ((i & (chunkFrames - 1)) === chunkFrames - 1) {
        onProgress?.(Math.min(99, Math.round((i / numFrames) * 100)));
        await yieldToEventLoop();
      }
    }
  }

  onProgress?.(100);
  return out;
}

// ============================================================================
// RFC 9639 Pure TypeScript Lossless FLAC Encoder (16-bit & 24-bit)
// ============================================================================

// Precomputed CRC-8 (poly 0x07) & CRC-16 (poly 0x8005) tables for FLAC frames
const FLAC_CRC8_TABLE = new Uint8Array(256);
const FLAC_CRC16_TABLE = new Uint16Array(256);

(function initFlacCrcTables() {
  for (let i = 0; i < 256; i++) {
    let c8 = i;
    for (let b = 0; b < 8; b++) {
      c8 = c8 & 0x80 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff;
    }
    FLAC_CRC8_TABLE[i] = c8;

    let c16 = i << 8;
    for (let b = 0; b < 8; b++) {
      c16 = c16 & 0x8000 ? ((c16 << 1) ^ 0x8005) & 0xffff : (c16 << 1) & 0xffff;
    }
    FLAC_CRC16_TABLE[i] = c16;
  }
})();

export function computeFlacCrc8(data: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = FLAC_CRC8_TABLE[crc ^ data[i]];
  }
  return crc;
}

export function computeFlacCrc16(data: Uint8Array, start: number, end: number): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc = ((crc << 8) ^ FLAC_CRC16_TABLE[((crc >>> 8) ^ data[i]) & 0xff]) & 0xffff;
  }
  return crc;
}

// Incremental RFC 1321 MD5 for FLAC STREAMINFO PCM signature
const MD5_K = new Uint32Array(64);
const MD5_S = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
}

class StreamingMd5 {
  private a0 = 0x67452301;
  private b0 = 0xefcdab89;
  private c0 = 0x98badcfe;
  private d0 = 0x10325476;
  private buf = new Uint8Array(64);
  private bufLen = 0;
  private totalBytes = 0;
  private m = new Uint32Array(16);

  private processBlock(block: Uint8Array, off: number): void {
    const m = this.m;
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      m[i] =
        (block[j] | (block[j + 1] << 8) | (block[j + 2] << 16) | (block[j + 3] << 24)) >>> 0;
    }

    let a = this.a0;
    let b = this.b0;
    let c = this.c0;
    let d = this.d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const s = MD5_S[i];
      const rot = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rot) >>> 0;
    }

    this.a0 = (this.a0 + a) >>> 0;
    this.b0 = (this.b0 + b) >>> 0;
    this.c0 = (this.c0 + c) >>> 0;
    this.d0 = (this.d0 + d) >>> 0;
  }

  public update(data: Uint8Array, length = data.length): void {
    this.totalBytes += length;
    let off = 0;
    if (this.bufLen > 0) {
      const need = 64 - this.bufLen;
      if (length < need) {
        this.buf.set(data.subarray(0, length), this.bufLen);
        this.bufLen += length;
        return;
      }
      this.buf.set(data.subarray(0, need), this.bufLen);
      this.processBlock(this.buf, 0);
      this.bufLen = 0;
      off = need;
    }
    while (off + 64 <= length) {
      this.processBlock(data, off);
      off += 64;
    }
    if (off < length) {
      this.buf.set(data.subarray(off, length), 0);
      this.bufLen = length - off;
    }
  }

  public digest(): Uint8Array {
    const bitLenLow = (this.totalBytes * 8) >>> 0;
    const bitLenHigh = Math.floor((this.totalBytes * 8) / 4294967296) >>> 0;

    this.buf[this.bufLen++] = 0x80;
    if (this.bufLen > 56) {
      this.buf.fill(0, this.bufLen, 64);
      this.processBlock(this.buf, 0);
      this.bufLen = 0;
    }
    this.buf.fill(0, this.bufLen, 56);
    const dv = new DataView(this.buf.buffer);
    dv.setUint32(56, bitLenLow, true);
    dv.setUint32(60, bitLenHigh, true);
    this.processBlock(this.buf, 0);

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, this.a0, true);
    outView.setUint32(4, this.b0, true);
    outView.setUint32(8, this.c0, true);
    outView.setUint32(12, this.d0, true);
    return out;
  }
}

class BitWriter {
  public buf: Uint8Array;
  public byteLen = 0;
  private bitBuf = 0;
  private bitCount = 0;

  constructor(initialCapacity = 32768) {
    this.buf = new Uint8Array(initialCapacity);
  }

  public reset(): void {
    this.byteLen = 0;
    this.bitBuf = 0;
    this.bitCount = 0;
  }

  private ensure(extraBytes: number): void {
    if (this.byteLen + extraBytes <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.byteLen + extraBytes) nextCap *= 2;
    const grown = new Uint8Array(nextCap);
    grown.set(this.buf.subarray(0, this.byteLen), 0);
    this.buf = grown;
  }

  public writeBits(value: number, bits: number): void {
    if (bits <= 0) return;
    // Handle >24-bit writes cleanly in two steps to avoid JS 32-bit sign/shift issues
    if (bits > 24) {
      const hiBits = bits - 16;
      const hiVal = Math.floor(value / 65536);
      this.writeBits(hiVal, hiBits);
      this.writeBits(value & 0xffff, 16);
      return;
    }
    const mask = bits === 32 ? 0xffffffff : (1 << bits) - 1;
    let v = value & mask;
    let rem = bits;
    while (rem > 0) {
      const take = Math.min(rem, 8 - this.bitCount);
      const shift = rem - take;
      this.bitBuf = (this.bitBuf << take) | ((v >>> shift) & ((1 << take) - 1));
      this.bitCount += take;
      rem -= take;
      if (this.bitCount === 8) {
        this.ensure(1);
        this.buf[this.byteLen++] = this.bitBuf & 0xff;
        this.bitBuf = 0;
        this.bitCount = 0;
      }
    }
  }

  public writeSignedBits(value: number, bits: number): void {
    if (bits <= 31) {
      const mask = (1 << bits) - 1;
      this.writeBits(value & mask, bits);
    } else {
      // 32-bit signed
      this.writeBits((value >>> 16) & 0xffff, 16);
      this.writeBits(value & 0xffff, 16);
    }
  }

  public writeUnaryZeroesThenOne(zeroes: number): void {
    let rem = zeroes;
    while (rem >= 24) {
      this.writeBits(0, 24);
      rem -= 24;
    }
    if (rem > 0) {
      this.writeBits(0, rem);
    }
    this.writeBits(1, 1);
  }

  public writeByteAligned(byte: number): void {
    this.ensure(1);
    this.buf[this.byteLen++] = byte & 0xff;
  }

  public alignToByte(): void {
    if (this.bitCount > 0) {
      this.ensure(1);
      this.buf[this.byteLen++] = (this.bitBuf << (8 - this.bitCount)) & 0xff;
      this.bitBuf = 0;
      this.bitCount = 0;
    }
  }

  public copyBytes(): Uint8Array {
    return this.buf.slice(0, this.byteLen);
  }
}

function writeFlacUtf8Number(bw: BitWriter, n: number): void {
  if (n < 0x80) {
    bw.writeByteAligned(n);
  } else if (n < 0x800) {
    bw.writeByteAligned(0xc0 | (n >>> 6));
    bw.writeByteAligned(0x80 | (n & 0x3f));
  } else if (n < 0x10000) {
    bw.writeByteAligned(0xe0 | (n >>> 12));
    bw.writeByteAligned(0x80 | ((n >>> 6) & 0x3f));
    bw.writeByteAligned(0x80 | (n & 0x3f));
  } else if (n < 0x200000) {
    bw.writeByteAligned(0xf0 | (n >>> 18));
    bw.writeByteAligned(0x80 | ((n >>> 12) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 6) & 0x3f));
    bw.writeByteAligned(0x80 | (n & 0x3f));
  } else if (n < 0x4000000) {
    bw.writeByteAligned(0xf8 | (n >>> 24));
    bw.writeByteAligned(0x80 | ((n >>> 18) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 12) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 6) & 0x3f));
    bw.writeByteAligned(0x80 | (n & 0x3f));
  } else {
    bw.writeByteAligned(0xfc | Math.floor(n / 1073741824));
    bw.writeByteAligned(0x80 | ((n >>> 24) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 18) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 12) & 0x3f));
    bw.writeByteAligned(0x80 | ((n >>> 6) & 0x3f));
    bw.writeByteAligned(0x80 | (n & 0x3f));
  }
}

function flacSampleRateCode(sr: number): number {
  switch (sr) {
    case 88200: return 1;
    case 176400: return 2;
    case 192000: return 3;
    case 8000: return 4;
    case 16000: return 5;
    case 22050: return 6;
    case 24000: return 7;
    case 32000: return 8;
    case 44100: return 9;
    case 48000: return 10;
    case 96000: return 11;
    default: return 0; // 0 = get from STREAMINFO (valid per RFC 9639)
  }
}

function bitsNeededSigned(maxAbs: number): number {
  if (maxAbs === 0) return 1;
  let b = 1;
  let limit = 1;
  while (limit <= maxAbs) {
    limit *= 2;
    b++;
  }
  return Math.min(31, b);
}

interface FixedCandidate {
  order: number;
  useRice2: boolean;
  partOrder: number;
  riceParams: number[];
  rawBitsPerPart: number[];
  totalBits: number;
}

function computeFixedResiduals(
  samples: Int32Array,
  n: number,
  order: number,
  out: Float64Array
): void {
  if (order === 0) {
    for (let i = 0; i < n; i++) out[i] = samples[i];
  } else if (order === 1) {
    for (let i = 1; i < n; i++) out[i - 1] = samples[i] - samples[i - 1];
  } else if (order === 2) {
    for (let i = 2; i < n; i++) out[i - 2] = samples[i] - 2 * samples[i - 1] + samples[i - 2];
  } else if (order === 3) {
    for (let i = 3; i < n; i++) {
      out[i - 3] = samples[i] - 3 * samples[i - 1] + 3 * samples[i - 2] - samples[i - 3];
    }
  } else {
    for (let i = 4; i < n; i++) {
      out[i - 4] =
        samples[i] - 4 * samples[i - 1] + 6 * samples[i - 2] - 4 * samples[i - 3] + samples[i - 4];
    }
  }
}

function evaluateFixedCandidate(
  residuals: Float64Array,
  n: number,
  order: number,
  subBps: number
): FixedCandidate {
  // Choose partition order (0..3) such that blockSize is divisible by 2^p and first partition has > 0 samples
  let partOrder = 0;
  for (let p = 3; p >= 0; p--) {
    const parts = 1 << p;
    if (n % parts === 0 && n / parts > order) {
      partOrder = p;
      break;
    }
  }

  const numParts = 1 << partOrder;
  const partLen = n / numParts;
  const riceParams = new Array<number>(numParts).fill(0);
  const rawBitsPerPart = new Array<number>(numParts).fill(0);
  let maxRiceNeeded = 0;

  // First pass: estimate optimal Rice parameter per partition
  let offset = 0;
  for (let p = 0; p < numParts; p++) {
    const count = p === 0 ? partLen - order : partLen;
    let sumAbs = 0;
    let maxAbs = 0;
    for (let i = 0; i < count; i++) {
      const a = Math.abs(residuals[offset + i]);
      sumAbs += a;
      if (a > maxAbs) maxAbs = a;
    }
    const meanAbs = count > 0 ? sumAbs / count : 0;
    let k = meanAbs > 0.5 ? Math.floor(Math.log2(meanAbs * 1.442695)) : 0;
    if (k < 0) k = 0;
    if (k > 30) k = 30;

    // Refine k across [k-1, k, k+1] for minimum exact coded bits
    let bestK = k;
    let bestBits = Infinity;
    for (let cand = Math.max(0, k - 1); cand <= Math.min(30, k + 2); cand++) {
      const div = Math.pow(2, cand);
      let bits = 0;
      let maxQ = 0;
      for (let i = 0; i < count; i++) {
        const r = residuals[offset + i];
        const u = r >= 0 ? r * 2 : -r * 2 - 1;
        const q = Math.floor(u / div);
        if (q > maxQ) maxQ = q;
        bits += q + 1 + cand;
      }
      // Avoid pathological unary runs (>2000 zeroes)
      if (maxQ <= 1024 && bits < bestBits) {
        bestBits = bits;
        bestK = cand;
      }
    }

    const unencodedBits = bitsNeededSigned(maxAbs);
    const escapeTotalBits = 5 + count * unencodedBits;
    if (!Number.isFinite(bestBits) || escapeTotalBits < bestBits) {
      riceParams[p] = -1; // mark escape partition
      rawBitsPerPart[p] = unencodedBits;
    } else {
      riceParams[p] = bestK;
      if (bestK > maxRiceNeeded) maxRiceNeeded = bestK;
    }
    offset += count;
  }

  const useRice2 = maxRiceNeeded >= 15;
  const paramWidth = useRice2 ? 5 : 4;

  // Compute exact total bit cost for this FIXED subframe (header 8 + warmup + residual header 6 + partitions)
  let totalBits = 8 + order * subBps + 2 + 4;
  offset = 0;
  for (let p = 0; p < numParts; p++) {
    const count = p === 0 ? partLen - order : partLen;
    totalBits += paramWidth;
    const k = riceParams[p];
    if (k < 0) {
      totalBits += 5 + count * rawBitsPerPart[p];
    } else {
      const div = Math.pow(2, k);
      for (let i = 0; i < count; i++) {
        const r = residuals[offset + i];
        const u = r >= 0 ? r * 2 : -r * 2 - 1;
        totalBits += Math.floor(u / div) + 1 + k;
      }
    }
    offset += count;
  }

  return { order, useRice2, partOrder, riceParams, rawBitsPerPart, totalBits };
}

function encodeSubframe(
  bw: BitWriter,
  samples: Int32Array,
  n: number,
  subBps: number,
  scratchResiduals: Float64Array[]
): void {
  // 1. Check CONSTANT subframe
  const first = samples[0];
  let allSame = true;
  for (let i = 1; i < n; i++) {
    if (samples[i] !== first) {
      allSame = false;
      break;
    }
  }
  if (allSame) {
    // Subframe header: 0 (pad) | 000000 (CONSTANT) | 0 (no wasted bits) = 0x00
    bw.writeBits(0, 8);
    bw.writeSignedBits(first, subBps);
    return;
  }

  // 2. Evaluate FIXED orders 0..4 (only orders < n)
  const verbatimBits = 8 + n * subBps;
  let best: FixedCandidate | null = null;
  const maxOrder = Math.min(4, n - 1);

  for (let order = 0; order <= maxOrder; order++) {
    computeFixedResiduals(samples, n, order, scratchResiduals[order]);
    const cand = evaluateFixedCandidate(scratchResiduals[order], n, order, subBps);
    if (!best || cand.totalBits < best.totalBits) {
      best = cand;
    }
  }

  // 3. Fallback to VERBATIM if FIXED is not smaller
  if (!best || best.totalBits >= verbatimBits) {
    // Subframe header: 0 | 000001 (VERBATIM) | 0 = 0x02
    bw.writeBits(0x02, 8);
    for (let i = 0; i < n; i++) {
      bw.writeSignedBits(samples[i], subBps);
    }
    return;
  }

  // 4. Write optimal FIXED subframe
  // Subframe header: 0 | (001000 + order) | 0 = ((8 + order) << 1)
  bw.writeBits((8 + best.order) << 1, 8);
  for (let i = 0; i < best.order; i++) {
    bw.writeSignedBits(samples[i], subBps);
  }

  // Residual coding method (2 bits: 00 = Rice, 01 = Rice2) + partition order (4 bits)
  bw.writeBits(best.useRice2 ? 1 : 0, 2);
  bw.writeBits(best.partOrder, 4);

  const paramWidth = best.useRice2 ? 5 : 4;
  const escapeCode = best.useRice2 ? 31 : 15;
  const numParts = 1 << best.partOrder;
  const partLen = n / numParts;
  const res = scratchResiduals[best.order];
  let offset = 0;

  for (let p = 0; p < numParts; p++) {
    const count = p === 0 ? partLen - best.order : partLen;
    const k = best.riceParams[p];
    if (k < 0) {
      bw.writeBits(escapeCode, paramWidth);
      const rawBits = best.rawBitsPerPart[p];
      bw.writeBits(rawBits, 5);
      for (let i = 0; i < count; i++) {
        bw.writeSignedBits(res[offset + i], rawBits);
      }
    } else {
      bw.writeBits(k, paramWidth);
      const div = Math.pow(2, k);
      for (let i = 0; i < count; i++) {
        const r = res[offset + i];
        const u = r >= 0 ? r * 2 : -r * 2 - 1;
        const q = Math.floor(u / div);
        const rem = u - q * div;
        bw.writeUnaryZeroesThenOne(q);
        if (k > 0) bw.writeBits(rem, k);
      }
    }
    offset += count;
  }
}

function encodeFlacFrameInto(
  bw: BitWriter,
  chData: Int32Array[],
  subBpsList: number[],
  channelAssignment: number,
  blockSize: number,
  sampleRate: number,
  bitDepth: 16 | 24,
  frameNumber: number,
  scratchResiduals: Float64Array[]
): void {
  bw.reset();

  // Sync code (14 bits: 0x3FFE) + reserved (0) + blocking strategy (0 = fixed)
  bw.writeByteAligned(0xff);
  bw.writeByteAligned(0xf8);

  // Block size code (4 bits) + Sample rate code (4 bits)
  let bsCode = 7; // 16-bit (blockSize - 1)
  if (blockSize === 4096) bsCode = 12;
  else if (blockSize === 2048) bsCode = 11;
  else if (blockSize === 1024) bsCode = 10;
  else if (blockSize === 512) bsCode = 9;
  else if (blockSize === 256) bsCode = 8;
  else if (blockSize <= 256) bsCode = 6;
  const srCode = flacSampleRateCode(sampleRate);
  bw.writeByteAligned((bsCode << 4) | srCode);

  // Channel assignment (4 bits) + Sample size code (3 bits) + reserved (0)
  const bpsCode = bitDepth === 16 ? 4 : 6;
  bw.writeByteAligned((channelAssignment << 4) | (bpsCode << 1));

  // UTF-8 coded frame number
  writeFlacUtf8Number(bw, frameNumber);

  // Explicit block size bytes if code 6 or 7
  if (bsCode === 6) {
    bw.writeByteAligned(blockSize - 1);
  } else if (bsCode === 7) {
    const v = blockSize - 1;
    bw.writeByteAligned((v >>> 8) & 0xff);
    bw.writeByteAligned(v & 0xff);
  }

  // Frame Header CRC-8
  const crc8 = computeFlacCrc8(bw.buf, 0, bw.byteLen);
  bw.writeByteAligned(crc8);

  // Subframes
  for (let c = 0; c < chData.length; c++) {
    encodeSubframe(bw, chData[c], blockSize, subBpsList[c], scratchResiduals);
  }

  // Zero-pad to byte boundary
  bw.alignToByte();

  // Frame Footer CRC-16
  const crc16 = computeFlacCrc16(bw.buf, 0, bw.byteLen);
  bw.writeByteAligned((crc16 >>> 8) & 0xff);
  bw.writeByteAligned(crc16 & 0xff);
}

export async function encodeFlac(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24,
  onProgress?: (pct: number) => void
): Promise<Uint8Array> {
  const numChannels = Math.min(2, Math.max(1, channels.length));
  const numFrames = channels[0]?.length ?? 0;
  const blockSize = 4096;
  const scale = bitDepth === 24 ? 8388608 : 32768;
  const minVal = -scale;
  const maxVal = scale - 1;
  const bytesPerSample = bitDepth / 8;

  const tpdf = makeTpdfPrng(0x243f6a88);
  const md5 = new StreamingMd5();

  // Scratch buffers reused per block
  const leftBuf = new Int32Array(blockSize);
  const rightBuf = new Int32Array(blockSize);
  const midBuf = new Int32Array(blockSize);
  const sideBuf = new Int32Array(blockSize);
  const pcmScratch = new Uint8Array(blockSize * numChannels * bytesPerSample);
  const scratchResiduals = Array.from({ length: 5 }, () => new Float64Array(blockSize));
  const bwIndep = new BitWriter(blockSize * numChannels * 4 + 256);
  const bwMs = new BitWriter(blockSize * numChannels * 4 + 256);

  const encodedFrames: Uint8Array[] = [];
  let minFrameSize = 0xffffff;
  let maxFrameSize = 0;
  let totalEncodedBytes = 0;

  const totalBlocks = Math.max(1, Math.ceil(numFrames / blockSize));

  for (let frameIdx = 0; frameIdx < totalBlocks; frameIdx++) {
    const start = frameIdx * blockSize;
    const count = Math.min(blockSize, numFrames - start);
    if (count <= 0) break;

    let pcmOff = 0;
    if (numChannels === 1) {
      const ch0 = channels[0];
      for (let i = 0; i < count; i++) {
        let s = ch0[start + i];
        if (!Number.isFinite(s)) s = 0;
        const clamped = s < -1 ? -1 : s > 1 ? 1 : s;
        let q = Math.round(clamped * scale + tpdf());
        if (q < minVal) q = minVal;
        else if (q > maxVal) q = maxVal;
        leftBuf[i] = q;
        pcmScratch[pcmOff++] = q & 0xff;
        pcmScratch[pcmOff++] = (q >>> 8) & 0xff;
        if (bitDepth === 24) pcmScratch[pcmOff++] = (q >>> 16) & 0xff;
      }
      md5.update(pcmScratch, pcmOff);

      encodeFlacFrameInto(
        bwIndep,
        [leftBuf],
        [bitDepth],
        0, // mono
        count,
        sampleRate,
        bitDepth,
        frameIdx,
        scratchResiduals
      );
      const frameBytes = bwIndep.copyBytes();
      encodedFrames.push(frameBytes);
      totalEncodedBytes += frameBytes.length;
      if (frameBytes.length < minFrameSize) minFrameSize = frameBytes.length;
      if (frameBytes.length > maxFrameSize) maxFrameSize = frameBytes.length;
    } else {
      const ch0 = channels[0];
      const ch1 = channels[1];
      for (let i = 0; i < count; i++) {
        let sL = ch0[start + i];
        let sR = ch1[start + i];
        if (!Number.isFinite(sL)) sL = 0;
        if (!Number.isFinite(sR)) sR = 0;
        const cL = sL < -1 ? -1 : sL > 1 ? 1 : sL;
        const cR = sR < -1 ? -1 : sR > 1 ? 1 : sR;
        let qL = Math.round(cL * scale + tpdf());
        let qR = Math.round(cR * scale + tpdf());
        if (qL < minVal) qL = minVal;
        else if (qL > maxVal) qL = maxVal;
        if (qR < minVal) qR = minVal;
        else if (qR > maxVal) qR = maxVal;
        leftBuf[i] = qL;
        rightBuf[i] = qR;
        midBuf[i] = (qL + qR) >> 1;
        sideBuf[i] = qL - qR;

        pcmScratch[pcmOff++] = qL & 0xff;
        pcmScratch[pcmOff++] = (qL >>> 8) & 0xff;
        if (bitDepth === 24) pcmScratch[pcmOff++] = (qL >>> 16) & 0xff;
        pcmScratch[pcmOff++] = qR & 0xff;
        pcmScratch[pcmOff++] = (qR >>> 8) & 0xff;
        if (bitDepth === 24) pcmScratch[pcmOff++] = (qR >>> 16) & 0xff;
      }
      md5.update(pcmScratch, pcmOff);

      // Evaluate both Independent Stereo (0x1) and Mid-Side Stereo (0xA) and emit the smaller lossless frame
      encodeFlacFrameInto(
        bwIndep,
        [leftBuf, rightBuf],
        [bitDepth, bitDepth],
        1,
        count,
        sampleRate,
        bitDepth,
        frameIdx,
        scratchResiduals
      );
      encodeFlacFrameInto(
        bwMs,
        [midBuf, sideBuf],
        [bitDepth, bitDepth + 1],
        10,
        count,
        sampleRate,
        bitDepth,
        frameIdx,
        scratchResiduals
      );

      const bestBw = bwMs.byteLen < bwIndep.byteLen ? bwMs : bwIndep;
      const frameBytes = bestBw.copyBytes();
      encodedFrames.push(frameBytes);
      totalEncodedBytes += frameBytes.length;
      if (frameBytes.length < minFrameSize) minFrameSize = frameBytes.length;
      if (frameBytes.length > maxFrameSize) maxFrameSize = frameBytes.length;
    }

    if ((frameIdx & 7) === 7) {
      onProgress?.(Math.min(99, Math.round(((frameIdx + 1) / totalBlocks) * 100)));
      await yieldToEventLoop();
    }
  }

  if (encodedFrames.length === 0) {
    minFrameSize = 0;
    maxFrameSize = 0;
  }

  // Assemble complete FLAC stream: 'fLaC' (4) + STREAMINFO header (4) + STREAMINFO body (34) + frames
  const headerLen = 4 + 4 + 34;
  const output = new Uint8Array(headerLen + totalEncodedBytes);
  const view = new DataView(output.buffer);

  // 'fLaC' magic
  output[0] = 0x66;
  output[1] = 0x4c;
  output[2] = 0x61;
  output[3] = 0x43;

  // METADATA_BLOCK_HEADER: last-block=1 (0x80), type=0 (STREAMINFO), length=34
  output[4] = 0x80;
  output[5] = 0x00;
  output[6] = 0x00;
  output[7] = 34;

  // STREAMINFO body (bytes 8..41)
  const streamBlockSize = Math.max(16, Math.min(blockSize, Math.max(16, numFrames)));
  view.setUint16(8, streamBlockSize, false); // min block size
  view.setUint16(10, streamBlockSize, false); // max block size

  // min frame size (24-bit BE)
  output[12] = (minFrameSize >>> 16) & 0xff;
  output[13] = (minFrameSize >>> 8) & 0xff;
  output[14] = minFrameSize & 0xff;

  // max frame size (24-bit BE)
  output[15] = (maxFrameSize >>> 16) & 0xff;
  output[16] = (maxFrameSize >>> 8) & 0xff;
  output[17] = maxFrameSize & 0xff;

  // 20-bit sampleRate | 3-bit (ch-1) | 5-bit (bps-1) | 36-bit totalSamples
  output[18] = (sampleRate >>> 12) & 0xff;
  output[19] = (sampleRate >>> 4) & 0xff;
  output[20] =
    ((sampleRate & 0x0f) << 4) |
    (((numChannels - 1) & 0x07) << 1) |
    (((bitDepth - 1) >>> 4) & 0x01);
  const totalSamplesHi4 = Math.floor(numFrames / 4294967296) & 0x0f;
  output[21] = (((bitDepth - 1) & 0x0f) << 4) | totalSamplesHi4;
  view.setUint32(22, numFrames >>> 0, false);

  // 128-bit MD5 signature of unencoded PCM
  const md5Digest = md5.digest();
  output.set(md5Digest, 26);

  // Copy frames
  let writeOff = headerLen;
  for (const frame of encodedFrames) {
    output.set(frame, writeOff);
    writeOff += frame.length;
  }

  onProgress?.(100);
  return output;
}

export function downloadBinaryFile(data: Uint8Array, filename: string, mimeType: string): void {
  const safeName = filename.replace(/[<>:"/\\|?*]+/g, '_');
  if (tryHostSaveBinaryFile({ filename: safeName, mimeType, bytes: data })) {
    return;
  }
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const blob = new Blob([ab], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}
