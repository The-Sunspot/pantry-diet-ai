import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decryptApiKeyFromBackup,
  encryptApiKeyForBackup,
} from '../src/utils/backupCipher';
import {
  analyzeWeightAndDietTrend,
  buildSmoothedWeightSeries,
  computeDynamicDailyGoals,
  estimateBodyComposition,
  normalizeWellandAdcsToOhms,
} from '../src/utils/bodyMetrics';
import {
  computeMacrosForGrams,
  kjToKcal,
  sumMealItems,
} from '../src/utils/nutrition';
import {
  bytesToBase64,
  parseAfuWellandPacket,
} from '../src/utils/scaleProtocol';
import {
  HARNESS_TOOL_LABELS,
  HARNESS_TOOLS,
} from '../src/utils/harnessSchemas';
import type {
  BodyProfile,
  BodyWeightRecord,
  DailyMacroHistoryPoint,
} from '../src/types/models';

const BASE_PROFILE: BodyProfile = {
  sex: 'male',
  age: 26,
  heightCm: 174,
  initialWeightKg: 75,
  targetWeightKg: 67,
  activityLevel: 'light',
  weeklyLossRateKg: 0.5,
  proteinPerKg: 1.8,
  fatPerKg: 0.85,
  workoutExtraKcal: 220,
  autoSyncGoals: true,
  calibratedRestTdeeKcal: null,
  preferredScaleDeviceId: null,
  appleHealthShortcutName: '私厨食记写入健康',
};

test('1. 动态热量引擎：标准休息日算式左右严格相等 (TDEE - 缺口 === 每日目标)', () => {
  const res = computeDynamicDailyGoals({
    profile: BASE_PROFILE,
    latestWeight: null,
    trainingMode: 'rest',
    currentSodiumGoal: 2000,
  });

  assert.equal(res.hitSafeMinFloor, false);
  assert.equal(
    res.goals.dailyCalories,
    res.restTdeeKcal - res.dailyDeficitKcal,
    '休息日总卡路里必须严格等于 TDEE - 减脂缺口'
  );
  // 宏量营养素折算热量与总卡路里误差在四舍五入 4 kcal 以内
  const macroKcal =
    res.goals.dailyProtein * 4 +
    res.goals.dailyCarbs * 4 +
    res.goals.dailyFat * 9;
  assert.ok(
    Math.abs(macroKcal - res.goals.dailyCalories) <= 4,
    `宏量总和 ${macroKcal} 应贴合目标卡路里 ${res.goals.dailyCalories}`
  );
});

test('2. 回归测试：大基数体重 (3079 - 825 = 2254) 算式严格一致且采用校正体重合理分配碳水', () => {
  const highWeightProfile: BodyProfile = {
    ...BASE_PROFILE,
    initialWeightKg: 154.5,
    activityLevel: 'sedentary',
    weeklyLossRateKg: 0.75, // dailyDeficitKcal = 825
    calibratedRestTdeeKcal: 3079,
  };

  const res = computeDynamicDailyGoals({
    profile: highWeightProfile,
    latestWeight: null,
    trainingMode: 'rest',
  });

  assert.equal(res.restTdeeKcal, 3079);
  assert.equal(res.dailyDeficitKcal, 825);
  assert.equal(
    res.goals.dailyCalories,
    3079 - 825,
    '3079 - 825 必须严格等于 2254，绝不能被蛋白+脂肪系数反向撑大到 2491！'
  );
  assert.ok(
    res.goals.dailyCarbs >= 150,
    `大基数减脂采用校正参考体重后碳水应充裕易坚持（实际 ${res.goals.dailyCarbs}g），不应被压到50g`
  );
  const macroKcal =
    res.goals.dailyProtein * 4 +
    res.goals.dailyCarbs * 4 +
    res.goals.dailyFat * 9;
  assert.ok(
    Math.abs(macroKcal - 2254) <= 4,
    `宏量热量 ${macroKcal} 必须等于 2254 (±4)`
  );
  assert.match(res.equationText, /3079 - 减脂缺口 825 = 2254 kcal/);
});

test('3. 动态热量引擎：运动日加餐 (+220 kcal) 算式与高碳水分配验证', () => {
  const restRes = computeDynamicDailyGoals({
    profile: BASE_PROFILE,
    trainingMode: 'rest',
  });
  const workoutRes = computeDynamicDailyGoals({
    profile: BASE_PROFILE,
    trainingMode: 'workout',
  });

  assert.equal(
    workoutRes.goals.dailyCalories,
    restRes.goals.dailyCalories + 220
  );
  assert.ok(
    workoutRes.goals.dailyCarbs > restRes.goals.dailyCarbs + 35,
    '运动日增加的热量主要应分配给碳水补充糖原'
  );
});

test('4. 动态热量引擎：有体脂率时自动启用 Katch-McArdle 去脂体重公式', () => {
  const wLog: BodyWeightRecord = {
    id: 'w1',
    date: '2026-12-28',
    measuredAt: '2026-12-28T07:30:00Z',
    weightKg: 74,
    bodyFatPct: 20,
    bmi: 24.4,
    fatFreeMassKg: 59.2,
    skeletalMuscleKg: 33,
    waterPct: 56,
    impedanceOhm: 510,
    bmrKcal: 1649,
    source: 'ble_scale',
    note: '',
  };
  const res = computeDynamicDailyGoals({
    profile: BASE_PROFILE,
    latestWeight: wLog,
    trainingMode: 'rest',
  });

  assert.match(res.formulaName, /Katch-McArdle/);
  assert.equal(res.bmrKcal, Math.round(370 + 21.6 * 59.2));
});

test('5. 动态热量引擎：极低体重遇到大缺口触发安全保护底线时明确标注', () => {
  const tinyFemale: BodyProfile = {
    ...BASE_PROFILE,
    sex: 'female',
    age: 30,
    heightCm: 155,
    initialWeightKg: 45,
    activityLevel: 'sedentary',
    weeklyLossRateKg: 0.75, // -825 kcal 会低于 1150 安全底线
  };
  const res = computeDynamicDailyGoals({
    profile: tinyFemale,
    trainingMode: 'rest',
  });

  assert.equal(res.hitSafeMinFloor, true);
  assert.equal(res.goals.dailyCalories, res.safeMinCalories);
  assert.match(res.equationText, /触发健康保护底线/);
});

test('6. AFU-WL-TZ-A1 蓝牙协议：解析 0xAC 0x29 实时体重帧与锁定阻抗帧', () => {
  // 构造 AFUScale 0xAC 0x29 最终测量帧 (kind = 0x02, weight = 74.25kg, adc0 = 520Ω)
  // decode3: (0x69 - 0x68)*65.536 + 8714/1000 = 65.536 + 8.714 = 74.25 kg
  const frame = new Uint8Array(20);
  frame[0] = 0xac;
  frame[1] = 0x29;
  frame[2] = 0x02;
  frame[4] = (520 >> 8) & 0xff;
  frame[5] = 520 & 0xff;
  frame[10] = 0x69;
  frame[11] = (8714 >> 8) & 0xff;
  frame[12] = 8714 & 0xff;

  const parsed = parseAfuWellandPacket(bytesToBase64(frame));
  if (!parsed) throw new Error('Expected parsed packet');
  assert.equal(parsed.isFinal, true);
  assert.equal(parsed.isStable, true);
  assert.equal(parsed.weightKg, 74.25);
  assert.equal(parsed.impedanceOhm, 520);

  const comp = estimateBodyComposition({
    weightKg: parsed.weightKg,
    profile: BASE_PROFILE,
    impedanceOhm: parsed.impedanceOhm,
  });
  assert.ok(comp.bodyFatPct !== null && comp.bodyFatPct > 10 && comp.bodyFatPct < 35);
  assert.ok(comp.fatFreeMassKg !== null && comp.fatFreeMassKg > 45);
});

test('7. AFU-WL-TZ-A1 蓝牙协议：Scale27 PACKET_WEIGHT (213) 校验和解析与防错过滤', () => {
  // 构造 Scale27 PACKET_WEIGHT (213): stable=1, kg_division=0, grams=73800 (73.80kg)
  const encoded = ((1 << 31) | 73800) >>> 0;
  const pkt = new Uint8Array(20);
  pkt[0] = 0xac;
  pkt[1] = 0x27;
  pkt[2] = (encoded >>> 24) & 0xff;
  pkt[3] = (encoded >>> 16) & 0xff;
  pkt[4] = (encoded >>> 8) & 0xff;
  pkt[5] = encoded & 0xff;
  pkt[6] = 1; // mode
  pkt[18] = 213; // PACKET_WEIGHT
  let sum = 0;
  for (let i = 2; i < 19; i++) sum += pkt[i];
  pkt[19] = sum & 0x1f;

  const res = parseAfuWellandPacket(bytesToBase64(pkt));
  if (!res) throw new Error('Expected parsed Scale27 packet');
  assert.equal(res.weightKg, 73.8);
  assert.equal(res.isStable, true);
  assert.equal(res.isFinal, false);

  // 破坏校验和应返回 null
  pkt[19] = (pkt[19] + 3) & 0x1f;
  assert.equal(parseAfuWellandPacket(bytesToBase64(pkt)), null);
});

test('8. 沃莱高值 ADC (>=1500) 阻抗标准化与平滑趋势、水钠潴留及自适应 TDEE 诊断', () => {
  // 沃莱原始高值 ADC=4300 在 75kg 下标准化后应为 500Ω；异常过低值 ADC=1600 (50Ω < 100Ω) 应被安全过滤为 null
  const normOhm = normalizeWellandAdcsToOhms([4300], 75);
  assert.equal(normOhm, 500);
  assert.equal(normalizeWellandAdcsToOhms([1600], 75), null);

  const logs: BodyWeightRecord[] = [
    {
      id: '1',
      date: '2026-12-20',
      measuredAt: '2026-12-20T08:00:00Z',
      weightKg: 75.0,
      bodyFatPct: 21,
      bmi: 24.8,
      fatFreeMassKg: 59.2,
      skeletalMuscleKg: null,
      waterPct: null,
      impedanceOhm: null,
      bmrKcal: 1650,
      source: 'manual',
      note: '',
    },
    {
      id: '2',
      date: '2026-12-23',
      measuredAt: '2026-12-23T08:00:00Z',
      weightKg: 74.6,
      bodyFatPct: 20.8,
      bmi: 24.6,
      fatFreeMassKg: 59.1,
      skeletalMuscleKg: null,
      waterPct: null,
      impedanceOhm: null,
      bmrKcal: 1650,
      source: 'manual',
      note: '',
    },
    {
      id: '3',
      date: '2026-12-26',
      measuredAt: '2026-12-26T08:00:00Z',
      weightKg: 74.2,
      bodyFatPct: 20.6,
      bmi: 24.5,
      fatFreeMassKg: 58.9,
      skeletalMuscleKg: null,
      waterPct: null,
      impedanceOhm: null,
      bmrKcal: 1645,
      source: 'manual',
      note: '',
    },
    {
      id: '4',
      date: '2026-12-27',
      measuredAt: '2026-12-27T08:00:00Z',
      weightKg: 74.8, // 较前一日上跳 +0.6kg
      bodyFatPct: 20.6,
      bmi: 24.7,
      fatFreeMassKg: 59.4,
      skeletalMuscleKg: null,
      waterPct: null,
      impedanceOhm: null,
      bmrKcal: 1650,
      source: 'manual',
      note: '',
    },
  ];

  const smoothed = buildSmoothedWeightSeries(logs);
  assert.equal(smoothed.length, 4);
  // 最后一天实测跳到 74.8，但 EMA 平滑趋势应远低于 74.8（过滤单日储水噪声）
  assert.ok(smoothed[3].trendWeightKg < 74.8);

  const dietHistory: DailyMacroHistoryPoint[] = [
    { date: '2026-12-20', calories: 1750, protein: 125, fat: 55, carbs: 185, sodium: 1800 },
    { date: '2026-12-21', calories: 1780, protein: 130, fat: 58, carbs: 180, sodium: 1900 },
    { date: '2026-12-23', calories: 1720, protein: 120, fat: 52, carbs: 190, sodium: 1700 },
    { date: '2026-12-25', calories: 1800, protein: 128, fat: 60, carbs: 185, sodium: 2000 },
    { date: '2026-12-26', calories: 1950, protein: 130, fat: 65, carbs: 210, sodium: 3850 }, // 前一日高钠火锅
  ];

  const diag = analyzeWeightAndDietTrend({
    smoothedSeries: smoothed,
    dietHistory,
    currentRestTdeeKcal: 2300,
    dailySodiumGoal: 2000,
  });

  assert.ok(diag.sodiumRetentionAlert, '前一日钠 3850mg + 次日涨重 0.6kg 必须触发水钠潴留提示');
  assert.match(diag.sodiumRetentionAlert!, /水钠潴留/);
  assert.ok(diag.adaptiveTdee, '满足 >=5天跨度与 >=4天有效饮食应计算出实测反推 TDEE');
});

test('9. 营养换算与加密备份：kJ转kcal、配料汇总与 API Key 加密往返一致性', () => {
  assert.equal(kjToKcal(1448), 346.1);
  const m = computeMacrosForGrams(110, {
    caloriesPer100: 346,
    proteinPer100: 7.4,
    fatPer100: 0.8,
    carbsPer100: 77.9,
    sodiumPer100: 2,
  });
  assert.equal(m.calories, 380.6);
  const total = sumMealItems([
    { calories: 380.6, protein: 8.1, fat: 0.9, carbs: 85.7, sodium: 2 },
    { calories: 114, protein: 3.5, fat: 0.3, carbs: 24.3, sodium: 4360 },
  ]);
  assert.equal(total.calories, 495);
  assert.equal(total.sodium, 4362);

  const rawKey = 'sk-or-v1-9876543210abcdef_测试密钥!@#';
  const enc = encryptApiKeyForBackup(rawKey);
  assert.ok(enc.startsWith('enc_v1:'));
  assert.notEqual(enc, rawKey);
  assert.equal(decryptApiKeyFromBackup(enc), rawKey);
});

test('10. 全功能开放 AI Harness 工具协议完整性校验（20项跨会话/饮食/备忘/厨房/身体工具）', () => {
  assert.equal(HARNESS_TOOLS.length, 20);
  const seenNames = new Set<string>();

  for (const tool of HARNESS_TOOLS) {
    assert.equal(tool.type, 'function');
    const fn = tool.function;
    assert.ok(fn.name && !seenNames.has(fn.name), `重复或缺失工具名: ${fn.name}`);
    seenNames.add(fn.name);
    assert.ok(
      HARNESS_TOOL_LABELS[fn.name],
      `工具 ${fn.name} 必须配置中文可读状态标签`
    );
    assert.equal(fn.parameters.type, 'object');
    for (const reqKey of fn.parameters.required || []) {
      assert.ok(
        reqKey in fn.parameters.properties,
        `工具 ${fn.name} 的必填参数 ${reqKey} 必须在 properties 中声明`
      );
    }
  }

  // 验证用户要求的关键全栈操作能力均已注册
  const mustHaveTools = [
    'search_chat_history',
    'read_chat_session',
    'get_meals_by_date_range',
    'add_meal_dishes',
    'modify_meal_records',
    'list_memos',
    'add_memo',
    'update_memo',
    'delete_memo',
    'list_pantry_ingredients',
    'upsert_pantry_ingredient',
    'delete_pantry_ingredient',
    'manage_recycle_bin',
    'get_body_and_goal_status',
    'log_or_delete_body_weight',
    'update_body_profile_or_goals',
  ];
  for (const name of mustHaveTools) {
    assert.ok(seenNames.has(name), `缺少核心 Harness 工具: ${name}`);
  }
});
