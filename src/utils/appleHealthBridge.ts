import * as Linking from 'expo-linking';
import { BodyWeightRecord } from '../types/models';
import { formatDateKey } from './nutrition';

/**
 * 通过 iOS「快捷指令 (Shortcuts)」免付费证书把体重、BMI、体脂率写入系统「苹果健康」
 * 传入文本为 JSON 字典：{"weight":74.20,"bmi":24.5,"fat":21.3}
 */
export async function syncRecordToAppleHealthViaShortcut(params: {
  record: Pick<BodyWeightRecord, 'weightKg' | 'bmi' | 'bodyFatPct'>;
  shortcutName: string;
}): Promise<void> {
  const { record, shortcutName } = params;
  const payload: Record<string, number> = {
    weight: Math.round(record.weightKg * 100) / 100,
  };
  if (record.bmi && record.bmi > 0) {
    payload.bmi = Math.round(record.bmi * 10) / 10;
  }
  if (record.bodyFatPct !== null && record.bodyFatPct > 0) {
    payload.fat = Math.round(record.bodyFatPct * 10) / 10;
  }

  const jsonText = JSON.stringify(payload);
  const nameEnc = encodeURIComponent(shortcutName.trim() || '私厨食记写入健康');
  const textEnc = encodeURIComponent(jsonText);
  const successCb = encodeURIComponent('pantrydietai://health-saved');
  const cancelCb = encodeURIComponent('pantrydietai://health-cancelled');

  const url = `shortcuts://x-callback-url/run-shortcut?name=${nameEnc}&input=text&text=${textEnc}&x-success=${successCb}&x-cancel=${cancelCb}`;
  await Linking.openURL(url);
}

export interface IncomingAppleHealthSyncData {
  weightKg: number;
  bodyFatPct: number | null;
  date: string;
}

/**
 * 解析从 iOS 快捷指令传入的苹果健康 / 华为运动健康同步 URL：
 * 示例：pantrydietai://health-sync?weight=74.2&fat=21.3&date=2026-12-27
 */
export function parseIncomingHealthSyncUrl(
  rawUrl: string | null
): IncomingAppleHealthSyncData | null {
  if (!rawUrl) return null;
  const lower = rawUrl.toLowerCase();
  if (!lower.includes('health-sync')) return null;

  const parsed = Linking.parse(rawUrl);
  const qp = parsed.queryParams || {};

  const wRaw = Number(qp.weight ?? qp.weightKg ?? qp.w);
  if (!Number.isFinite(wRaw) || wRaw <= 20 || wRaw >= 250) {
    return null;
  }

  // 若误传了“斤”（例如 > 125 且未标注 unit=kg，或明确 unit=jin），支持 unit=jin 自动除 2
  const unitStr = String(qp.unit || 'kg').toLowerCase();
  const weightKg =
    unitStr === 'jin' || unitStr === '斤'
      ? Math.round((wRaw / 2) * 100) / 100
      : Math.round(wRaw * 100) / 100;

  const fatRaw = Number(qp.fat ?? qp.bodyFat ?? qp.bf);
  let bodyFatPct: number | null = null;
  if (Number.isFinite(fatRaw) && fatRaw > 0) {
    // 兼容快捷指令传小数 0.213 或百分数 21.3
    const normalizedFat = fatRaw <= 1 ? fatRaw * 100 : fatRaw;
    if (normalizedFat >= 3 && normalizedFat <= 65) {
      bodyFatPct = Math.round(normalizedFat * 10) / 10;
    }
  }

  const dateParam = typeof qp.date === 'string' ? qp.date.trim() : '';
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
    ? dateParam
    : formatDateKey(new Date());

  return {
    weightKg,
    bodyFatPct,
    date: validDate,
  };
}

export const APPLE_HEALTH_SHORTCUT_SETUP_GUIDE = `### 双向连通「苹果健康」极简配置指南（免 $99 付费证书）

#### 方向一：把本 App 蓝牙称重写入「苹果健康」
在 iOS 自带 **「快捷指令」** App 新建一条名为 **\`私厨食记写入健康\`** 的捷径，仅需 3 步：
1. 添加动作 **「从输入中获取词典」**（输入选：快捷指令输入）
2. 添加动作 **「记录健康样本」** → 类型选 **体重**，值填 **词典值（键填 \`weight\`）**，单位选 **千克 (kg)**
3. *(可选记录体脂)* 添加 **「如果」**（词典值 \`fat\` 有任何值）→ 内部放 **「记录健康样本」** → 类型选 **体脂率**，值填 **词典值 \`fat\`**

配好后，在本页点击「写入苹果健康」即可 1 秒落库并自动跳回！

---

#### 方向二：从「苹果健康 / 华为运动健康」自动同步回本 App
在「快捷指令 → 自动化」中新建一条（如“当打开『私厨食记』或关闭『华为运动健康』时立即运行”）：
1. **查找健康样本**：类型选 **体重**，排序选 **开始日期（最新优先）**，限制 **1 个**
2. **打开 URL**：填入 \`pantrydietai://health-sync?weight=[健康样本的值]\`

每次触发时，最新体重就会自动同步进本机并实时更新你的热量与碳水目标！`;
