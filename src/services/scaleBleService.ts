import { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { BodyProfile } from '../types/models';
import {
  estimateBodyComposition,
  EstimatedScaleMetrics,
} from '../utils/bodyMetrics';
import {
  buildUserSyncPacketBase64,
  parseAfuWellandPacket,
} from '../utils/scaleProtocol';

export { parseAfuWellandPacket } from '../utils/scaleProtocol';
export type { ParsedScalePacket } from '../utils/scaleProtocol';

const AFU_SERVICE_UUID = '0000ffb0-0000-1000-8000-00805f9b34fb';
const AFU_WRITE_UUID = '0000ffb1-0000-1000-8000-00805f9b34fb';
const AFU_NOTIFY_UUID = '0000ffb2-0000-1000-8000-00805f9b34fb';

export function isNativeBleAvailable(): boolean {
  return Boolean(NativeModules?.BlePlx);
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
      callbacks.onError(
        '未授予蓝牙权限，请在 iOS 系统设置中允许「私厨食记」使用蓝牙'
      );
    }
  }, true);

  return {
    cancel: cleanup,
  };
}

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

  callbacks.onStatusChange(
    '[模拟预览] 已发现 AFU-WL-TZ-A1，正在测量实时体重...'
  );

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
