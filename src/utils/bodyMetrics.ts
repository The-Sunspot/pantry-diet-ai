import {
  ACTIVITY_LEVEL_LABELS,
  BodyProfile,
  BodyWeightRecord,
  DailyMacroHistoryPoint,
  DayTrainingMode,
  DynamicGoalComputation,
  UserGoals,
} from '../types/models';

function clamp(val: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * 将沃莱 / 蚂蚁阿福 A1 (AFU-WL-TZ-A1) 原始 ADC 值换算为人体生物电阻抗 (Ω)
 * 对应开源协议 normalize_impendences
 */
export function normalizeWellandAdcsToOhms(
  rawAdcs: number[],
  weightKg: number
): number | null {
  for (const raw of rawAdcs) {
    if (!Number.isFinite(raw) || raw <= 0) continue;
    let adjusted = raw;
    if (adjusted >= 1500 && weightKg > 0) {
      adjusted = ((adjusted - 1000 + weightKg * 10 * -0.4) / 0.6) / 10;
    }
    const rounded = round2(adjusted);
    if (rounded >= 100 && rounded <= 1500) {
      return rounded;
    }
  }
  return null;
}

export function computeBmi(weightKg: number, heightCm: number): number {
  if (weightKg <= 0 || heightCm <= 0) return 0;
  const hM = heightCm / 100;
  return round1(weightKg / (hM * hM));
}

/**
 * Segal 四分室 BIA 去脂体重公式（与 ant-afu-welland-scale 同源）
 */
function computeSegalFatFreeMassKg(params: {
  weightKg: number;
  heightCm: number;
  age: number;
  sex: 'male' | 'female';
  resistanceOhm: number;
}): number {
  const { weightKg, heightCm, age, sex, resistanceOhm } = params;
  const hSq = heightCm * heightCm;
  if (sex === 'male') {
    const ffm1 =
      9.33285 +
      0.0006636 * hSq -
      0.02117 * resistanceOhm +
      0.62854 * weightKg -
      0.1238 * age;
    const bf1 = (100 * (weightKg - ffm1)) / weightKg;
    if (bf1 < 20) {
      return clamp(ffm1, weightKg * 0.4, weightKg * 0.96);
    }
    const ffm2 =
      14.52435 +
      0.0008858 * hSq -
      0.02999 * resistanceOhm +
      0.42688 * weightKg -
      0.07002 * age;
    return clamp(ffm2, weightKg * 0.4, weightKg * 0.96);
  }

  const ffmFemale1 =
    10.43485 +
    0.00064602 * hSq -
    0.01397 * resistanceOhm +
    0.42087 * weightKg;
  const bfF1 = (100 * (weightKg - ffmFemale1)) / weightKg;
  if (bfF1 < 30) {
    return clamp(ffmFemale1, weightKg * 0.35, weightKg * 0.94);
  }
  const ffmFemale2 =
    9.37938 +
    0.00091186 * hSq -
    0.01466 * resistanceOhm +
    0.2999 * weightKg -
    0.07012 * age;
  return clamp(ffmFemale2, weightKg * 0.35, weightKg * 0.94);
}

export interface EstimatedScaleMetrics {
  weightKg: number;
  bmi: number;
  impedanceOhm: number | null;
  bodyFatPct: number | null;
  fatFreeMassKg: number | null;
  skeletalMuscleKg: number | null;
  waterPct: number | null;
  bmrKcal: number;
}

/**
 * 基于称重与（可选）生物电阻抗或手动输入的体脂率，推算完整身体成分指标
 */
export function estimateBodyComposition(params: {
  weightKg: number;
  profile: Pick<BodyProfile, 'sex' | 'age' | 'heightCm'>;
  impedanceOhm?: number | null;
  explicitBodyFatPct?: number | null;
}): EstimatedScaleMetrics {
  const weightKg = round2(Math.max(20, params.weightKg));
  const { sex, age, heightCm } = params.profile;
  const bmi = computeBmi(weightKg, heightCm);
  const impedanceOhm =
    params.impedanceOhm &&
    params.impedanceOhm >= 100 &&
    params.impedanceOhm <= 1500
      ? round1(params.impedanceOhm)
      : null;

  let bodyFatPct: number | null = null;
  let fatFreeMassKg: number | null = null;

  if (
    params.explicitBodyFatPct !== undefined &&
    params.explicitBodyFatPct !== null &&
    params.explicitBodyFatPct > 2 &&
    params.explicitBodyFatPct < 65
  ) {
    bodyFatPct = round1(params.explicitBodyFatPct);
    fatFreeMassKg = round1(weightKg * (1 - bodyFatPct / 100));
  } else if (impedanceOhm !== null) {
    const ffm = computeSegalFatFreeMassKg({
      weightKg,
      heightCm,
      age,
      sex,
      resistanceOhm: impedanceOhm,
    });
    const rawBf = (100 * (weightKg - ffm)) / weightKg;
    bodyFatPct = round1(clamp(rawBf, sex === 'male' ? 4 : 9, 58));
    fatFreeMassKg = round1(weightKg * (1 - bodyFatPct / 100));
  }

  let skeletalMuscleKg: number | null = null;
  let waterPct: number | null = null;

  if (bodyFatPct !== null && fatFreeMassKg !== null) {
    const bonePct = sex === 'male' ? 4.5 : 4.0;
    const musclePct = clamp(100 - bodyFatPct - bonePct, 20, 92);
    const skeletalPct = clamp(musclePct * 0.527, 12, 65);
    skeletalMuscleKg = round1((weightKg * skeletalPct) / 100);
    waterPct = round1(clamp((100 - bodyFatPct) * 0.7, 30, 78));
  }

  const bmrKcal =
    fatFreeMassKg !== null
      ? Math.round(370 + 21.6 * fatFreeMassKg) // Katch-McArdle
      : Math.round(
          10 * weightKg +
            6.25 * heightCm -
            5 * age +
            (sex === 'male' ? 5 : -161) // Mifflin-St Jeor
        );

  return {
    weightKg,
    bmi,
    impedanceOhm,
    bodyFatPct,
    fatFreeMassKg,
    skeletalMuscleKg,
    waterPct,
    bmrKcal,
  };
}

/**
 * 科学动态每日热量与宏量营养素计算引擎：
 * - 有体脂率/去脂体重时优先采用 Katch-McArdle 公式（对减脂保肌最准确）
 * - 无体脂率时自动降级 Mifflin-St Jeor 公式
 * - 支持「休息日 / 运动日」双档位碳水补充，摆脱运动手表虚高的消耗数字
 */
export function computeDynamicDailyGoals(params: {
  profile: BodyProfile;
  latestWeight?: BodyWeightRecord | null;
  trainingMode: DayTrainingMode;
  currentSodiumGoal?: number;
}): DynamicGoalComputation {
  const { profile, latestWeight, trainingMode } = params;
  const sodiumGoal = params.currentSodiumGoal || 2000;

  const refWeight =
    latestWeight && latestWeight.weightKg > 25
      ? latestWeight.weightKg
      : profile.initialWeightKg || 72;

  const refBf =
    latestWeight &&
    latestWeight.bodyFatPct !== null &&
    latestWeight.bodyFatPct > 2
      ? latestWeight.bodyFatPct
      : null;

  const refLbm =
    latestWeight &&
    latestWeight.fatFreeMassKg !== null &&
    latestWeight.fatFreeMassKg > 15
      ? latestWeight.fatFreeMassKg
      : refBf !== null
        ? round1(refWeight * (1 - refBf / 100))
        : null;

  let bmrKcal: number;
  let formulaName: string;

  if (refLbm !== null) {
    bmrKcal = Math.round(370 + 21.6 * refLbm);
    formulaName = `Katch-McArdle（去脂体重 ${refLbm}kg）`;
  } else {
    bmrKcal = Math.round(
      10 * refWeight +
        6.25 * profile.heightCm -
        5 * profile.age +
        (profile.sex === 'male' ? 5 : -161)
    );
    formulaName = 'Mifflin-St Jeor（身高体重年龄）';
  }

  const activityMult =
    ACTIVITY_LEVEL_LABELS[profile.activityLevel]?.multiplier || 1.375;

  const usedCalibratedTdee = Boolean(
    profile.calibratedRestTdeeKcal && profile.calibratedRestTdeeKcal >= 1100
  );
  const restTdeeKcal = usedCalibratedTdee
    ? Math.round(profile.calibratedRestTdeeKcal!)
    : Math.round(bmrKcal * activityMult);

  // 1 kg 脂肪组织热量约 7700 kcal
  const dailyDeficitKcal = Math.round((profile.weeklyLossRateKg * 7700) / 7);
  const safeMinCalories = Math.max(
    profile.sex === 'male' ? 1350 : 1150,
    Math.round(bmrKcal * 0.82)
  );

  const rawRestTargetKcal = restTdeeKcal - dailyDeficitKcal;
  const hitSafeMinFloor = rawRestTargetKcal < safeMinCalories;
  const restTargetKcal = hitSafeMinFloor ? safeMinCalories : rawRestTargetKcal;

  const workoutBonusKcal =
    trainingMode === 'workout' ? Math.max(0, profile.workoutExtraKcal) : 0;
  // 总目标卡路里严格等于算式结果，绝不被下方蛋白质/脂肪系数反向撑大！
  const finalCalories = Math.round(restTargetKcal + workoutBonusKcal);

  // 大基数科学配比优化（ISSN 运动营养指南）：
  // 当 BMI >= 28 时，脂肪组织本身不需要按总体重配给 1.8g/kg 蛋白质与 0.85g/kg 脂肪（否则蛋白脂肪虚高、碳水被压到极低难坚持）。
  // 有实测去脂体重 LBM 时参考 LBM；无体脂率时采用校正参考体重 AdjustedBW = IBW(BMI 22.5) + 0.32 * (W - IBW)
  const heightM = Math.max(1.2, profile.heightCm / 100);
  const currentBmi = refWeight / (heightM * heightM);
  const idealWeightKg = 22.5 * heightM * heightM;
  const macroRefWeightKg =
    currentBmi >= 28 && refWeight > idealWeightKg
      ? idealWeightKg + 0.32 * (refWeight - idealWeightKg)
      : refWeight;

  const rawProtein = Math.round(macroRefWeightKg * profile.proteinPerKg);
  const baseProtein =
    refLbm !== null && currentBmi >= 28
      ? Math.min(Math.round(refWeight * profile.proteinPerKg), Math.round(refLbm * 2.1))
      : rawProtein;

  // 运动日额外热量的 15% 补给蛋白质，85% 补给碳水（补充肌糖原）
  const extraProtein =
    workoutBonusKcal > 0 ? Math.round((workoutBonusKcal * 0.15) / 4) : 0;
  let dailyProtein = Math.max(50, baseProtein + extraProtein);
  let dailyFat = Math.max(30, Math.round(macroRefWeightKg * profile.fatPerKg));

  // 保底碳水至少 50g (200 kcal)；若高体重或大缺口下 蛋白+脂肪 超出可用热量预算，按比例温和缩放蛋白与脂肪，确保 P*4 + F*9 + C*4 === finalCalories
  const minCarbsGrams = 50;
  const maxProteinAndFatKcal = Math.max(
    360,
    finalCalories - minCarbsGrams * 4
  );
  const currentProteinAndFatKcal = dailyProtein * 4 + dailyFat * 9;
  if (currentProteinAndFatKcal > maxProteinAndFatKcal) {
    const scale = maxProteinAndFatKcal / currentProteinAndFatKcal;
    dailyProtein = Math.max(45, Math.floor(dailyProtein * scale));
    dailyFat = Math.max(25, Math.floor(dailyFat * scale));
  }

  const remainingForCarbs = Math.max(
    minCarbsGrams * 4,
    finalCalories - dailyProtein * 4 - dailyFat * 9
  );
  const dailyCarbs = Math.max(minCarbsGrams, Math.round(remainingForCarbs / 4));

  const bonusPart =
    workoutBonusKcal > 0 ? ` + 运动加碳 ${workoutBonusKcal}` : '';
  const equationText = hitSafeMinFloor
    ? `日常消耗 ${restTdeeKcal} - 减脂缺口 ${dailyDeficitKcal} → 触发健康保护底线 ${safeMinCalories}${bonusPart} = ${finalCalories} kcal`
    : `日常消耗 ${restTdeeKcal} - 减脂缺口 ${dailyDeficitKcal}${bonusPart} = ${finalCalories} kcal`;

  const goals: UserGoals = {
    dailyCalories: finalCalories,
    dailyProtein,
    dailyFat,
    dailyCarbs,
    dailySodium: sodiumGoal,
  };

  return {
    goals,
    formulaName,
    bmrKcal,
    restTdeeKcal,
    dailyDeficitKcal,
    safeMinCalories,
    hitSafeMinFloor,
    equationText,
    trainingMode,
    workoutBonusKcal,
    referenceWeightKg: round2(refWeight),
    referenceBodyFatPct: refBf,
    referenceLbmKg: refLbm,
    usedCalibratedTdee,
  };
}

export interface SmoothedWeightPoint {
  date: string;
  shortDate: string; // MM/DD
  rawWeightKg: number;
  trendWeightKg: number; // EMA 平滑去水肿趋势体重
  bodyFatPct: number | null;
  recordId: string;
}

/**
 * 按天聚合（每天取最新一条）并计算指数移动平均（EMA alpha=0.25）平滑趋势体重
 * 能有效过滤高钠饮食、储水、排便造成的单日 0.5~1.2kg 假性波动
 */
export function buildSmoothedWeightSeries(
  records: BodyWeightRecord[],
  maxPoints = 30
): SmoothedWeightPoint[] {
  if (records.length === 0) return [];

  // records 通常按时间倒序传入，先按日期聚合并转为正序计算 EMA
  const latestByDate = new Map<string, BodyWeightRecord>();
  for (const r of records) {
    const existing = latestByDate.get(r.date);
    if (!existing || r.measuredAt >= existing.measuredAt) {
      latestByDate.set(r.date, r);
    }
  }

  const asc = Array.from(latestByDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  const alpha = 0.25;
  let ema = asc[0].weightKg;
  const series: SmoothedWeightPoint[] = asc.map((r, idx) => {
    ema = idx === 0 ? r.weightKg : alpha * r.weightKg + (1 - alpha) * ema;
    return {
      date: r.date,
      shortDate: r.date.slice(5).replace('-', '/'),
      rawWeightKg: round2(r.weightKg),
      trendWeightKg: round2(ema),
      bodyFatPct: r.bodyFatPct,
      recordId: r.id,
    };
  });

  return series.slice(-maxPoints);
}

export interface WeightDietDiagnostics {
  /** 水钠潴留智能解释（昨日高钠 + 今日体重上跳） */
  sodiumRetentionAlert: string | null;
  /** 7~14天真实饮食×平滑体重反推的真实 TDEE */
  adaptiveTdee: {
    estimatedTdeeKcal: number;
    avgIntakeKcal: number;
    trendDeltaKg: number;
    spanDays: number;
    diffFromCurrentTdee: number;
    suggestionText: string;
  } | null;
}

function daysBetweenDateKeys(startDate: string, endDate: string): number {
  const [y1, m1, d1] = startDate.split('-').map(Number);
  const [y2, m2, d2] = endDate.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / (24 * 3600 * 1000));
}

function prevDateKey(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d - 1);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function analyzeWeightAndDietTrend(params: {
  smoothedSeries: SmoothedWeightPoint[];
  dietHistory: DailyMacroHistoryPoint[];
  currentRestTdeeKcal: number;
  dailySodiumGoal: number;
}): WeightDietDiagnostics {
  const { smoothedSeries, dietHistory, currentRestTdeeKcal, dailySodiumGoal } =
    params;

  const dietByDate = new Map(dietHistory.map((d) => [d.date, d]));

  // 1. 水钠潴留检测：最新称重日相比前一次称重上涨 >= 0.25kg，且前一天钠摄入超标
  let sodiumRetentionAlert: string | null = null;
  if (smoothedSeries.length >= 2) {
    const latest = smoothedSeries[smoothedSeries.length - 1];
    const prev = smoothedSeries[smoothedSeries.length - 2];
    const jumpKg = round2(latest.rawWeightKg - prev.rawWeightKg);
    const yesterdayDiet = dietByDate.get(prevDateKey(latest.date));
    const sodiumThreshold = Math.max(2200, dailySodiumGoal);

    if (jumpKg >= 0.25 && yesterdayDiet && yesterdayDiet.sodium >= sodiumThreshold) {
      sodiumRetentionAlert = `${latest.shortDate} 实测体重上升 +${jumpKg}kg，但前一日钠摄入高达 ${Math.round(yesterdayDiet.sodium)}mg（超出控钠线），属于典型的「水钠潴留储水」而非长脂肪！平滑趋势体重为 ${latest.trendWeightKg}kg，多喝水排钠 1~2 天即可回落。`;
    }
  }

  // 2. 近 14 天「真实摄入 × 平滑体重变化」反推真实日常代谢 (Adaptive TDEE)
  let adaptiveTdee: WeightDietDiagnostics['adaptiveTdee'] = null;
  const recentWeights = smoothedSeries.slice(-14);
  if (recentWeights.length >= 3) {
    const firstW = recentWeights[0];
    const lastW = recentWeights[recentWeights.length - 1];
    const spanDays = daysBetweenDateKeys(firstW.date, lastW.date);

    if (spanDays >= 5 && spanDays <= 21) {
      // 统计该区间内完整记录饮食的天数（>= 650 kcal 视为有效全天记录，防止漏记拉低均值）
      const validDiets = dietHistory.filter(
        (d) =>
          d.date >= firstW.date &&
          d.date <= lastW.date &&
          d.calories >= 650
      );

      if (validDiets.length >= 4) {
        const avgIntakeKcal = Math.round(
          validDiets.reduce((acc, x) => acc + x.calories, 0) / validDiets.length
        );
        const trendDeltaKg = round2(lastW.trendWeightKg - firstW.trendWeightKg);
        // 热量平衡方程：AvgIntake - RealTDEE = (DeltaWeight * 7700) / SpanDays
        const rawEstimatedTdee = Math.round(
          avgIntakeKcal - (trendDeltaKg * 7700) / spanDays
        );
        const estimatedTdeeKcal = clamp(rawEstimatedTdee, 1150, 4200);
        const diff = estimatedTdeeKcal - currentRestTdeeKcal;

        let suggestionText = `基于近 ${spanDays} 天平滑体重变化（${trendDeltaKg >= 0 ? '+' : ''}${trendDeltaKg}kg）与日均摄入（${avgIntakeKcal} kcal），反推你的真实日常代谢约为 ${estimatedTdeeKcal} kcal/天。`;
        if (Math.abs(diff) < 100) {
          suggestionText += '与当前公式估算值非常吻合，继续保持！';
        } else if (diff < 0) {
          suggestionText += `比当前设定偏低 ${Math.abs(diff)} kcal，若遇到平台期可一键采纳校准。`;
        } else {
          suggestionText += `比当前设定高出 ${diff} kcal，说明你真实消耗更高，可采纳校准适当放宽碳水额度。`;
        }

        adaptiveTdee = {
          estimatedTdeeKcal,
          avgIntakeKcal,
          trendDeltaKg,
          spanDays,
          diffFromCurrentTdee: diff,
          suggestionText,
        };
      }
    }
  }

  return {
    sodiumRetentionAlert,
    adaptiveTdee,
  };
}
