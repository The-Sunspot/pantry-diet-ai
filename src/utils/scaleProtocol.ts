import { BodyProfile } from '../types/models';
import { normalizeWellandAdcsToOhms } from './bodyMetrics';

const PACKET_WEIGHT = 213;
const PACKET_ADC = 214;

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  let i = 0;
  while (i < clean.length) {
    const c1 = B64_CHARS.indexOf(clean[i++]);
    const c2 = B64_CHARS.indexOf(clean[i++]);
    const ch3 = clean[i++];
    const ch4 = clean[i++];
    const c3 = ch3 === '=' || ch3 === undefined ? 64 : B64_CHARS.indexOf(ch3);
    const c4 = ch4 === '=' || ch4 === undefined ? 64 : B64_CHARS.indexOf(ch4);
    if (c1 < 0 || c2 < 0) break;
    const b1 = (c1 << 2) | (c2 >> 4);
    out.push(b1 & 0xff);
    if (c3 !== 64 && c3 >= 0) {
      const b2 = ((c2 & 15) << 4) | (c3 >> 2);
      out.push(b2 & 0xff);
      if (c4 !== 64 && c4 >= 0) {
        const b3 = ((c3 & 3) << 6) | c4;
        out.push(b3 & 0xff);
      }
    }
  }
  return new Uint8Array(out);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    const e0 = b0 >> 2;
    const e1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const e2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const e3 = b2 & 0x3f;

    result += B64_CHARS[e0] + B64_CHARS[e1];
    result += has1 ? B64_CHARS[e2] : '=';
    result += has2 ? B64_CHARS[e3] : '=';
  }
  return result;
}

function u16be(data: Uint8Array, offset: number): number {
  return ((data[offset] << 8) | data[offset + 1]) >>> 0;
}

function u32be(data: Uint8Array, offset: number): number {
  return (
    (data[offset] * 0x1000000 +
      ((data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3])) >>>
    0
  );
}

function getIntHelper(val: number): number {
  return Math.floor(val * 10) % 10 >= 9 ? Math.floor(val + 1) : Math.floor(val);
}

export function g2kgWelland(grams: number, division: number): number {
  const value = grams / 1000;
  if (division === 0) {
    const scaled = Math.floor((getIntHelper(value * 1000) + 5) / 10);
    return scaled / 100;
  }
  if (division === 1) {
    let raw = getIntHelper(value * 1000);
    if (raw % 10 === 9) raw += 10;
    let scaled = Math.floor(raw / 10);
    if (scaled % 2 !== 0) scaled += 1;
    return scaled / 100;
  }
  if (division === 2) {
    const raw = Math.floor((getIntHelper(value * 1000) + 20) / 10);
    const scaled =
      raw % 10 >= 5
        ? Math.floor(raw / 10) * 10 + 5
        : Math.floor(raw / 10) * 10;
    return scaled / 100;
  }
  if (division === 3) {
    const scaled = Math.floor((getIntHelper(value * 100) + 5) / 10);
    return scaled / 10;
  }
  if (division === 4) {
    let raw = getIntHelper(value * 100);
    if (raw % 10 === 9) raw += 10;
    let scaled = Math.floor(raw / 10);
    if (scaled % 2 !== 0) scaled += 1;
    return scaled / 10;
  }
  const precision = division <= 2 ? 2 : 1;
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function decodeEncodedWeight(encoded: number): {
  weightKg: number;
  isStable: boolean;
} {
  const grams = encoded & 0x3ffff;
  const kgDivision = (encoded & 0x1c0000) >>> 18;
  const isStable = ((encoded >>> 31) & 1) === 1;
  return {
    weightKg: g2kgWelland(grams, kgDivision),
    isStable,
  };
}

export interface ParsedScalePacket {
  weightKg: number;
  isStable: boolean;
  isFinal: boolean;
  impedanceOhm: number | null;
  rawHex: string;
}

/**
 * 解析蚂蚁阿福 × 沃莱 A1 (AFU-WL-TZ-A1) 0xFFB2 20字节通知帧
 * 同时兼容 Scale27Protocol (PACKET_WEIGHT=213 / PACKET_ADC=214) 与 AFUScale 0xAC 0x29 直解
 */
export function parseAfuWellandPacket(
  b64Value: string
): ParsedScalePacket | null {
  const b = base64ToBytes(b64Value);
  if (b.length < 20) return null;

  const rawHex = Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join(' ');

  // 1. Scale27Protocol 标准校验解码
  if ((b[1] & 0x80) === 0) {
    let sum17 = 0;
    for (let i = 2; i < 19; i++) {
      sum17 += b[i];
    }
    const checksumOk = (sum17 & 0x1f) === (b[19] & 0x1f);
    const packetType = b[18];

    if (checksumOk && packetType === PACKET_WEIGHT) {
      const encoded = u32be(b, 2);
      const { weightKg, isStable } = decodeEncodedWeight(encoded);
      if (weightKg >= 2 && weightKg <= 220) {
        return {
          weightKg,
          isStable,
          isFinal: false,
          impedanceOhm: null,
          rawHex,
        };
      }
    }

    if (checksumOk && packetType === PACKET_ADC) {
      const count = b[2];
      let offset = 4;
      const adcs: number[] = [];
      for (let k = 0; k < count; k++) {
        if (offset + 2 > 18) break;
        adcs.push(u16be(b, offset));
        offset += 2;
      }
      const mode = b[offset];
      offset += 1;
      if (mode === 1 && offset + 4 <= 18) {
        const { weightKg } = decodeEncodedWeight(u32be(b, offset));
        if (weightKg >= 2 && weightKg <= 220) {
          const impedanceOhm = normalizeWellandAdcsToOhms(adcs, weightKg);
          return {
            weightKg,
            isStable: true,
            isFinal: true,
            impedanceOhm,
            rawHex,
          };
        }
      }
    }
  }

  // 2. AFUScale 0xAC 0x29 帧兜底解析
  if (b[0] === 0xac && b[1] === 0x29) {
    const kind = b[2];
    const decode3 = (x: number, y: number, z: number) =>
      Math.round(((x - 0x68) * 65.536 + ((y << 8) | z) / 1000) * 100) / 100;

    if (kind === 0x02) {
      const adc0 = (b[4] << 8) | b[5];
      const adc1 = (b[6] << 8) | b[7];
      const weightKg = decode3(b[10], b[11], b[12]);
      if (weightKg >= 2 && weightKg <= 220) {
        const impedanceOhm =
          adc0 === 0 && adc1 === 0
            ? null
            : normalizeWellandAdcsToOhms([adc0, adc1], weightKg);
        return {
          weightKg,
          isStable: true,
          isFinal: true,
          impedanceOhm,
          rawHex,
        };
      }
    } else {
      const weightKg = decode3(b[3], b[4], b[5]);
      if (weightKg >= 2 && weightKg <= 220) {
        return {
          weightKg,
          isStable: (kind & 0x80) !== 0,
          isFinal: false,
          impedanceOhm: null,
          rawHex,
        };
      }
    }
  }

  return null;
}

export function buildUserSyncPacketBase64(
  profile: Pick<BodyProfile, 'sex' | 'age' | 'heightCm'>,
  deviceType = 0x29
): string {
  const buf = new Uint8Array(20);
  const nowSec = Math.floor(Date.now() / 1000) >>> 0;
  const tzOffsetQuarters =
    Math.round((-new Date().getTimezoneOffset() * 60) / 900) & 0xff;
  const sexVal = profile.sex === 'male' ? 1 : 2;

  buf[0] = 0xac;
  buf[1] = deviceType & 0xff;
  buf[2] = (nowSec >>> 24) & 0xff;
  buf[3] = (nowSec >>> 16) & 0xff;
  buf[4] = (nowSec >>> 8) & 0xff;
  buf[5] = nowSec & 0xff;
  buf[6] = tzOffsetQuarters;
  buf[7] = 0; // unit: 0 = kg
  buf[8] = 1; // user_index: 1
  buf[9] = Math.round(profile.heightCm) & 0xff;
  buf[10] = 0;
  buf[11] = 0;
  buf[12] = Math.round(profile.age) & 0xff;
  buf[13] = sexVal;
  buf[14] = 0;
  buf[15] = 0;
  buf[16] = 0x03; // enable impedance measurement flags
  buf[17] = 0x00;
  buf[18] = 0xd0;

  let checksum = 0;
  for (let i = 2; i < 19; i++) {
    checksum = (checksum + buf[i]) & 0xff;
  }
  buf[19] = checksum;
  return bytesToBase64(buf);
}
