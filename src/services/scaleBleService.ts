import { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { BodyProfile } from '../types/models';
import {
  estimateBodyComposition,
  EstimatedScaleMetrics,
  normalizeWellandAdcsToOhms,
} from '../utils/bodyMetrics';

const AFU_SERVICE_UUID = '0000ffb0-0000-1000-8000-00805f9b34fb';
const AFU_WRITE_UUID = '0000ffb1-0000-1000-8000-00805f9b34fb';
const AFU_NOTIFY_UUID = '0000ffb2-0000-1000-8000-00805f9b34fb';

const PACKET_WEIGHT = 213;
const PACKET_ADC = 214;

/**
 * 判断当前运行环境是否包含原生 BLE 模块：
 * - 在 GitHub Actions 编译并通过 iloader 安装的独立 .ipa 中为 true
 * - 在 Expo Go 壳子中为 false（此时自动降级并支持模拟体验或语音/截图记重，绝不闪退）
 */
export function isNativeBleAvailable(): boolean {
  return Boolean(NativeModules?.BlePlx);
}

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(b64: string): Uint8Array {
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

function bytesToBase64(bytes: Uint8Array): string {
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
    ((data[offset] * 0x1000000) +
      ((data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3])) >>>
    0
  );
}

function getIntHelper(val: number): number {
  return Math.floor(val * 10) % 10 >= 9 ? Math.floor(val + 1) : Math.floor(val);
}

function g2kgWelland(grams: number, division: number): number {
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
export function parseAfuWellandPacket(b64Value: string): ParsedScalePacket | null {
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
      let offset = 4; // payload[0]=device_type, payload[1]=b[2]=count, payload[2]=b[3], payload[3]=b[4]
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
      Math.round(
        ((x - 0x68) * 65.536 + ((y << 8) | z) / 1000) * 100
      ) / 100;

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

/**
 * 组装 Scale27 同步时间、单位(kg)与用户身高年龄性别数据包（写入 0xFFB1 激活测脂）
 */
function buildUserSyncPacketBase64(
  profile: Pick<BodyProfile, 'sex' | 'age' | 'heightCm'>,
  deviceType = 0x29
): string {
  const buf = new Uint8Array(20);
  const nowSec = Math.floor(Date.now() / 1000) >>> 0;
  const tzOffsetQuarters = Math.round((-new Date().getTimezoneOffset() * 60) / 900) & 0xff;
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

function isAfuScaleDevice(
  device: Device,
  preferredDeviceId?: string | null
): boolean {
  if (preferredDeviceId && device.id === preferredDeviceId) return true;
  const name = `${device.localName || ''} ${device.name || ''}`.toUpperCase();
  if (name.includes('CLONE')) return false;
  if (name.includes('AFU-WL') || name.includes('AFU_WL')) return true;
  const uuids = (device.serviceUUIDs || []).map((u) => u.toLowerCase());
  return uuids.some((u) => u.includes('ffb0'));
}

async function ensureAndroidBlePermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (Platform.Version >= 31) {
    await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ]);
  } else {
    await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
  }
}

export interface BleWeighingCallbacks {
  onStatusChange: (statusText: string) => void;
  onLiveWeight: (weightKg: number, isStable: boolean) => void;
  onCompleted: (result: {
    metrics: EstimatedScaleMetrics;
    deviceId: string;
    deviceName: string;
  }) => void;
  onError: (message: string) => void;
}

export interface BleWeighingSession {
  cancel: () => void;
}

let sharedBleManager: BleManager | null = null;

function getOrCreateBleManager(): BleManager {
  if (!sharedBleManager) {
    sharedBleManager = new BleManager();
  }
  return sharedBleManager;
}

/**
 * 启动一次真实的蚂蚁阿福体脂秤 (AFU-WL-TZ-A1) 蓝牙直连测量会话
 */
export function startAfuScaleBleSession(params: {
  profile: BodyProfile;
  callbacks: BleWeighingCallbacks;
  timeoutMs?: number;
}): BleWeighingSession {
  const { profile, callbacks, timeoutMs = 45000 } = params;

  if (!isNativeBleAvailable()) {
    callbacks.onError(
      '当前处于 Expo Go 预览壳，未内置原生蓝牙驱动。可点击下方「模拟阿福上秤体验」预览全流程，或打包 IPA 用 iloader 安装后真机直连。'
    );
    return { cancel: () => {} };
  }

  const manager = getOrCreateBleManager();
  let stopped = false;
  let connectedDevice: Device | null = null;
  let notifySub: Subscription | null = null;
  let stateSub: Subscription | null = null;
  let stableFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let overallTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStableWeightKg: number | null = null;

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (stableFallbackTimer) clearTimeout(stableFallbackTimer);
    if (overallTimer) clearTimeout(overallTimer);
    try {
      manager.stopDeviceScan();
    } catch {
      // ignore
    }
    try {
      notifySub?.remove();
    } catch {
      // ignore
    }
    try {
      stateSub?.remove();
    } catch {
      // ignore
    }
    if (connectedDevice) {
      const devId = connectedDevice.id;
      connectedDevice = null;
      manager.cancelDeviceConnection(devId).catch(() => {});
    }
  };

  const finalizeWithMeasurement = (
    weightKg: number,
    impedanceOhm: number | null,
    device: Device
  ) => {
    if (stopped) return;
    const devId = device.id;
    const devName = device.localName || device.name || 'AFU-WL-TZ-A1';
    cleanup();
    const metrics = estimateBodyComposition({
      weightKg,
      profile,
      impedanceOhm,
    });
    callbacks.onCompleted({
      metrics,
      deviceId: devId,
      deviceName: devName,
    });
  };

  overallTimer = setTimeout(() => {
    if (stopped) return;
    if (lastStableWeightKg && connectedDevice) {
      finalizeWithMeasurement(lastStableWeightKg, null, connectedDevice);
      return;
    }
    cleanup();
    callbacks.onError(
      '扫描超时未发现体脂秤。请赤脚轻踩亮体脂秤屏幕（并确认后台已关闭蚂蚁阿福 App 避免抢占蓝牙）后重试。'
    );
  }, timeoutMs);

  const connectAndListen = async (device: Device) => {
    if (stopped) return;
    try {
      manager.stopDeviceScan();
      callbacks.onStatusChange(
        `已发现 ${device.localName || device.name || '阿福体脂秤'}，正在建立连接...`
      );
      const connected = await manager.connectToDevice(device.id, {
        timeout: 10000,
      });
      if (stopped) {
        manager.cancelDeviceConnection(device.id).catch(() => {});
        return;
      }
      connectedDevice = connected;
      await connected.discoverAllServicesAndCharacteristics();
      if (stopped) return;

      callbacks.onStatusChange('已连接体脂秤 · 请赤脚平稳站立等待锁定体脂...');

      // 尝试向 0xFFB1 下发时间与身高年龄信息（激活测脂与 kg 单位），即使部分固件不支持也不阻塞
      const syncB64 = buildUserSyncPacketBase64(profile);
      connected
        .writeCharacteristicWithoutResponseForService(
          AFU_SERVICE_UUID,
          AFU_WRITE_UUID,
          syncB64
        )
        .catch(() =>
          connected
            .writeCharacteristicWithResponseForService(
              AFU_SERVICE_UUID,
              AFU_WRITE_UUID,
              syncB64
            )
            .catch(() => {})
        );

      notifySub = connected.monitorCharacteristicForService(
        AFU_SERVICE_UUID,
        AFU_NOTIFY_UUID,
        (err, characteristic) => {
          if (stopped) return;
          if (err) {
            // 若已经拿到稳定体重后秤主动断连，直接按已测得的稳定体重落库
            if (lastStableWeightKg !== null) {
              finalizeWithMeasurement(lastStableWeightKg, null, connected);
              return;
            }
            cleanup();
            callbacks.onError(`体脂秤连接中断：${err.message}`);
            return;
          }
          if (!characteristic?.value) return;

          const pkt = parseAfuWellandPacket(characteristic.value);
          if (!pkt) return;

          callbacks.onLiveWeight(pkt.weightKg, pkt.isStable);

          if (pkt.isFinal) {
            callbacks.onStatusChange(
              pkt.impedanceOhm
                ? `测脂完成（阻抗 ${pkt.impedanceOhm}Ω），正在计算体成分...`
                : '体重已锁定（未检测到赤脚阻抗，仅记录体重）'
            );
            finalizeWithMeasurement(pkt.weightKg, pkt.impedanceOhm, connected);
            return;
          }

          if (pkt.isStable) {
            lastStableWeightKg = pkt.weightKg;
            callbacks.onStatusChange(
              `体重已稳定 ${pkt.weightKg}kg · 正在测量双足生物电阻抗...`
            );
            // 若用户穿袜子称重，秤在体重稳定后约 3.5s 内可能只发稳定体重不发有效阻抗，设置兜底自动完成
            if (!stableFallbackTimer) {
              stableFallbackTimer = setTimeout(() => {
                if (!stopped && lastStableWeightKg !== null) {
                  finalizeWithMeasurement(lastStableWeightKg, null, connected);
                }
              }, 4200);
            }
          }
        }
      );
    } catch (e: any) {
      if (stopped) return;
      cleanup();
      callbacks.onError(
        `连接体脂秤失败：${e?.message || '请确认秤屏幕亮起且未被其他 App 占用'}`
      );
    }
  };

  const beginScan = async () => {
    await ensureAndroidBlePermissions();
    if (stopped) return;
    callbacks.onStatusChange(
      '正在搜索 AFU-WL-TZ-A1 · 请轻踩亮秤并赤脚站立（请先关掉后台蚂蚁阿福）...'
    );

    let connecting = false;
    manager.startDeviceScan(
      null,
      { allowDuplicates: true },
      (error, scannedDevice) => {
        if (stopped || connecting) return;
        if (error) {
          cleanup();
          callbacks.onError(`蓝牙扫描失败：${error.message}`);
          return;
        }
        if (
          scannedDevice &&
          isAfuScaleDevice(scannedDevice, profile.preferredScaleDeviceId)
        ) {
          connecting = true;
          connectAndListen(scannedDevice);
        }
      }
    );
  };

  stateSub = manager.onStateChange((state) => {
    if (stopped) return;
    if (state === 'PoweredOn') {
      stateSub?.remove();
      stateSub = null;
      beginScan();
    } else if (state === 'PoweredOff') {
      cleanup();
      callbacks.onError('手机蓝牙当前未开启，请在控制中心打开蓝牙后重试');
    } else if (state === 'Unauthorized') {
      cleanup();
      callbacks.onError('未授予蓝牙权限，请在 iOS 系统设置中允许「私厨食记」使用蓝牙');
    }
  }, true);

  return {
    cancel: cleanup,
  };
}

/**
 * 供 Expo Go 本地开发调试时体验完整的动态跳字 → 锁定阻抗 → 自动重算每日热量与碳水全流程
 */
export function startSimulatedAfuScaleSession(params: {
  profile: BodyProfile;
  baseWeightKg: number;
  callbacks: BleWeighingCallbacks;
}): BleWeighingSession {
  const { profile, baseWeightKg, callbacks } = params;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let cancelled = false;

  const targetW =
    Math.round((baseWeightKg + (Math.random() * 0.4 - 0.25)) * 20) / 20;

  callbacks.onStatusChange('[模拟预览] 已发现 AFU-WL-TZ-A1，正在测量实时体重...');

  const steps = [
    { ms: 350, w: Math.round(targetW * 0.45 * 10) / 10, stable: false },
    { ms: 750, w: Math.round((targetW - 1.2) * 10) / 10, stable: false },
    { ms: 1150, w: Math.round((targetW + 0.15) * 100) / 100, stable: false },
    { ms: 1600, w: targetW, stable: true },
  ];

  for (const st of steps) {
    timers.push(
      setTimeout(() => {
        if (cancelled) return;
        callbacks.onLiveWeight(st.w, st.stable);
        if (st.stable) {
          callbacks.onStatusChange(
            `[模拟预览] 体重已稳定 ${st.w}kg · 正在测量双足生物电阻抗...`
          );
        }
      }, st.ms)
    );
  }

  timers.push(
    setTimeout(() => {
      if (cancelled) return;
      const metrics = estimateBodyComposition({
        weightKg: targetW,
        profile,
        impedanceOhm: 518,
      });
      callbacks.onCompleted({
        metrics,
        deviceId: 'sim_afu_wl_tz_a1',
        deviceName: 'AFU-WL-TZ-A1 (模拟预览)',
      });
    }, 2500)
  );

  return {
    cancel: () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    },
  };
}
