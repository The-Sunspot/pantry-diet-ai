import { Ionicons } from '@expo/vector-icons';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useAnimatedValue,
  View,
} from 'react-native';
import { SimpleMarkdownText } from '../components/SimpleMarkdownText';
import {
  SheetScrollView,
  SwipeableSheetModal,
} from '../components/SwipeableSheetModal';
import { VoiceRecordButton } from '../components/VoiceRecordButton';
import { useApp } from '../context/AppContext';
import { parseBodyMetricsFromMediaOrVoiceAsync } from '../services/aiService';
import {
  BleWeighingSession,
  isNativeBleAvailable,
  startAfuScaleBleSession,
  startSimulatedAfuScaleSession,
} from '../services/scaleBleService';
import {
  ACTIVITY_LEVEL_LABELS,
  ActivityLevel,
  BodyProfile,
  BodyWeightRecord,
  WeightRecordSource,
} from '../types/models';
import {
  APPLE_HEALTH_SHORTCUT_SETUP_GUIDE,
  syncRecordToAppleHealthViaShortcut,
} from '../utils/appleHealthBridge';
import {
  analyzeWeightAndDietTrend,
  buildSmoothedWeightSeries,
  estimateBodyComposition,
  SmoothedWeightPoint,
} from '../utils/bodyMetrics';
import { formatDateKey, formatFriendlyDate } from '../utils/nutrition';

const SOURCE_LABELS: Record<WeightRecordSource, string> = {
  ble_scale: '蓝牙体脂秤',
  apple_health: '苹果健康',
  ai_vision_voice: 'AI 识图/语音',
  manual: '手动录入',
};

const LOSS_RATE_OPTIONS = [
  { rate: 0, label: '维持体重', sub: '0 缺口' },
  { rate: 0.25, label: '温和塑形', sub: '-275 kcal/天' },
  { rate: 0.5, label: '标准减脂', sub: '-550 kcal/天' },
  { rate: 0.75, label: '快速减脂', sub: '-825 kcal/天' },
];

export function BodyTrendScreen() {
  const {
    selectedDate,
    goals,
    bodyProfile,
    weightLogs,
    dietHistory,
    selectedDayTrainingMode,
    dynamicGoalInfo,
    providers,
    routing,
    updateBodyProfileAction,
    addWeightRecordAction,
    removeWeightRecordAction,
    setDayTrainingModeAction,
    refreshUsageSummary,
  } = useApp();

  const nativeBleSupported = isNativeBleAvailable();

  // BLE live weighing state
  const [isWeighing, setIsWeighing] = useState(false);
  const [bleStatusText, setBleStatusText] = useState('');
  const [liveWeightKg, setLiveWeightKg] = useState<number | null>(null);
  const [liveIsStable, setLiveIsStable] = useState(false);
  const bleSessionRef = useRef<BleWeighingSession | null>(null);

  // Trend chart filters
  const [chartWindow, setChartWindow] = useState<7 | 30>(14 as any);
  const [rangeMode, setRangeMode] = useState<7 | 30>(7);
  const [metricTab, setMetricTab] = useState<'weight' | 'bodyFat'>('weight');

  // Modals
  const [addWeightModalOpen, setAddWeightModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [healthBridgeModalOpen, setHealthBridgeModalOpen] = useState(false);

  // Manual / Voice / Screenshot Add Weight form
  const [manualWeightText, setManualWeightText] = useState('');
  const [manualFatText, setManualFatText] = useState('');
  const [aiWeightInput, setAiWeightInput] = useState('');
  const [reportPhoto, setReportPhoto] = useState<{
    uri: string;
    base64: string;
  } | null>(null);
  const [aiParsingWeight, setAiParsingWeight] = useState(false);

  // Profile editor form
  const [editSex, setEditSex] = useState<'male' | 'female'>(bodyProfile.sex);
  const [editAge, setEditAge] = useState(String(bodyProfile.age));
  const [editHeight, setEditHeight] = useState(String(bodyProfile.heightCm));
  const [editInitW, setEditInitW] = useState(
    String(bodyProfile.initialWeightKg)
  );
  const [editTargetW, setEditTargetW] = useState(
    String(bodyProfile.targetWeightKg)
  );
  const [editActivity, setEditActivity] = useState<ActivityLevel>(
    bodyProfile.activityLevel
  );
  const [editLossRate, setEditLossRate] = useState<number>(
    bodyProfile.weeklyLossRateKg
  );
  const [editProPerKg, setEditProPerKg] = useState(
    String(bodyProfile.proteinPerKg)
  );
  const [editFatPerKg, setEditFatPerKg] = useState(
    String(bodyProfile.fatPerKg)
  );
  const [editWorkoutKcal, setEditWorkoutKcal] = useState(
    String(bodyProfile.workoutExtraKcal)
  );
  const [editAutoSync, setEditAutoSync] = useState(bodyProfile.autoSyncGoals);
  const [shortcutNameText, setShortcutNameText] = useState(
    bodyProfile.appleHealthShortcutName
  );

  // Undo deleted weight log banner
  const [deletedWeightSnap, setDeletedWeightSnap] =
    useState<BodyWeightRecord | null>(null);
  const undoAnim = useAnimatedValue(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      bleSessionRef.current?.cancel();
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const latestRecord = weightLogs[0] || null;
  const fullSmoothed = useMemo(
    () => buildSmoothedWeightSeries(weightLogs, 30),
    [weightLogs]
  );
  const chartPoints = useMemo(
    () => fullSmoothed.slice(-rangeMode),
    [fullSmoothed, rangeMode]
  );

  const diagnostics = useMemo(
    () =>
      analyzeWeightAndDietTrend({
        smoothedSeries: fullSmoothed,
        dietHistory,
        currentRestTdeeKcal: dynamicGoalInfo.restTdeeKcal,
        dailySodiumGoal: goals.dailySodium,
      }),
    [fullSmoothed, dietHistory, dynamicGoalInfo.restTdeeKcal, goals.dailySodium]
  );

  const latestSmoothedPoint =
    fullSmoothed.length > 0 ? fullSmoothed[fullSmoothed.length - 1] : null;

  const startRealBleWeighing = () => {
    bleSessionRef.current?.cancel();
    setIsWeighing(true);
    setLiveWeightKg(null);
    setLiveIsStable(false);
    setBleStatusText('正在初始化蓝牙...');

    bleSessionRef.current = startAfuScaleBleSession({
      profile: bodyProfile,
      callbacks: {
        onStatusChange: (txt) => setBleStatusText(txt),
        onLiveWeight: (w, stable) => {
          setLiveWeightKg(w);
          setLiveIsStable(stable);
        },
        onCompleted: async ({ metrics, deviceId, deviceName }) => {
          setIsWeighing(false);
          setLiveWeightKg(null);
          const today = formatDateKey(new Date());
          await addWeightRecordAction({
            date: today,
            weightKg: metrics.weightKg,
            bodyFatPct: metrics.bodyFatPct,
            bmi: metrics.bmi,
            fatFreeMassKg: metrics.fatFreeMassKg,
            skeletalMuscleKg: metrics.skeletalMuscleKg,
            waterPct: metrics.waterPct,
            impedanceOhm: metrics.impedanceOhm,
            bmrKcal: metrics.bmrKcal,
            source: 'ble_scale',
            note: `${deviceName}${metrics.impedanceOhm ? ` · 阻抗 ${metrics.impedanceOhm}Ω` : ''}`,
          });
          if (
            deviceId &&
            deviceId !== 'sim_afu_wl_tz_a1' &&
            deviceId !== bodyProfile.preferredScaleDeviceId
          ) {
            await updateBodyProfileAction({
              ...bodyProfile,
              preferredScaleDeviceId: deviceId,
            });
          }
        },
        onError: (msg) => {
          setIsWeighing(false);
          setLiveWeightKg(null);
          Alert.alert('蓝牙上秤提示', msg);
        },
      },
    });
  };

  const startSimulatedWeighing = () => {
    bleSessionRef.current?.cancel();
    setIsWeighing(true);
    setLiveWeightKg(null);
    setLiveIsStable(false);
    const baseW = latestRecord?.weightKg || bodyProfile.initialWeightKg || 74.5;

    bleSessionRef.current = startSimulatedAfuScaleSession({
      profile: bodyProfile,
      baseWeightKg: baseW,
      callbacks: {
        onStatusChange: (txt) => setBleStatusText(txt),
        onLiveWeight: (w, stable) => {
          setLiveWeightKg(w);
          setLiveIsStable(stable);
        },
        onCompleted: async ({ metrics, deviceName }) => {
          setIsWeighing(false);
          setLiveWeightKg(null);
          await addWeightRecordAction({
            date: selectedDate,
            weightKg: metrics.weightKg,
            bodyFatPct: metrics.bodyFatPct,
            bmi: metrics.bmi,
            fatFreeMassKg: metrics.fatFreeMassKg,
            skeletalMuscleKg: metrics.skeletalMuscleKg,
            waterPct: metrics.waterPct,
            impedanceOhm: metrics.impedanceOhm,
            bmrKcal: metrics.bmrKcal,
            source: 'ble_scale',
            note: `${deviceName} · 阻抗 ${metrics.impedanceOhm}Ω`,
          });
        },
        onError: (msg) => {
          setIsWeighing(false);
          Alert.alert('提示', msg);
        },
      },
    });
  };

  const openProfileEditor = () => {
    setEditSex(bodyProfile.sex);
    setEditAge(String(bodyProfile.age));
    setEditHeight(String(bodyProfile.heightCm));
    setEditInitW(String(bodyProfile.initialWeightKg));
    setEditTargetW(String(bodyProfile.targetWeightKg));
    setEditActivity(bodyProfile.activityLevel);
    setEditLossRate(bodyProfile.weeklyLossRateKg);
    setEditProPerKg(String(bodyProfile.proteinPerKg));
    setEditFatPerKg(String(bodyProfile.fatPerKg));
    setEditWorkoutKcal(String(bodyProfile.workoutExtraKcal));
    setEditAutoSync(bodyProfile.autoSyncGoals);
    setProfileModalOpen(true);
  };

  const saveProfileEditor = async () => {
    const next: BodyProfile = {
      ...bodyProfile,
      sex: editSex,
      age: Math.max(12, Math.min(95, Number(editAge) || 26)),
      heightCm: Math.max(120, Math.min(230, Number(editHeight) || 174)),
      initialWeightKg: Math.max(30, Math.min(220, Number(editInitW) || 75)),
      targetWeightKg: Math.max(30, Math.min(220, Number(editTargetW) || 67)),
      activityLevel: editActivity,
      weeklyLossRateKg: editLossRate,
      proteinPerKg: Math.max(0.8, Math.min(3.2, Number(editProPerKg) || 1.8)),
      fatPerKg: Math.max(0.5, Math.min(1.8, Number(editFatPerKg) || 0.85)),
      workoutExtraKcal: Math.max(
        0,
        Math.min(1000, Math.round(Number(editWorkoutKcal) || 220))
      ),
      autoSyncGoals: editAutoSync,
    };
    await updateBodyProfileAction(next);
    setProfileModalOpen(false);
  };

  const openAddWeightSheet = () => {
    setManualWeightText(latestRecord ? String(latestRecord.weightKg) : '');
    setManualFatText(
      latestRecord?.bodyFatPct !== null &&
        latestRecord?.bodyFatPct !== undefined
        ? String(latestRecord.bodyFatPct)
        : ''
    );
    setAiWeightInput('');
    setReportPhoto(null);
    setAddWeightModalOpen(true);
  };

  const handlePickReportScreenshot = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('需要相册权限', '请在设置中允许访问相册以选择体脂报告截图');
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.85,
    });
    if (res.canceled || !res.assets?.length) return;
    const asset = res.assets[0];
    const ctx = ImageManipulator.manipulate(asset.uri);
    if (asset.width && asset.width > 1120) {
      ctx.resize({ width: 1120 });
    }
    const rendered = await ctx.renderAsync();
    const saved = await rendered.saveAsync({
      compress: 0.65,
      format: SaveFormat.JPEG,
      base64: true,
    });
    if (saved.base64) {
      setReportPhoto({ uri: saved.uri, base64: saved.base64 });
    }
  };

  const runAIExtractWeight = async (explicitVoice?: string) => {
    const txt = (
      explicitVoice !== undefined ? explicitVoice : aiWeightInput
    ).trim();
    if (!txt && !reportPhoto) return;

    setAiParsingWeight(true);
    try {
      const parsed = await parseBodyMetricsFromMediaOrVoiceAsync({
        userInput: txt,
        imageBase64: reportPhoto?.base64 || null,
        providers,
        routing,
      });
      setManualWeightText(String(parsed.weightKg));
      if (parsed.bodyFatPct !== null) {
        setManualFatText(String(parsed.bodyFatPct));
      }
      const est = estimateBodyComposition({
        weightKg: parsed.weightKg,
        profile: bodyProfile,
        explicitBodyFatPct: parsed.bodyFatPct,
      });
      await addWeightRecordAction({
        date: selectedDate,
        weightKg: est.weightKg,
        bodyFatPct: est.bodyFatPct,
        bmi: est.bmi,
        fatFreeMassKg: est.fatFreeMassKg,
        skeletalMuscleKg: parsed.skeletalMuscleKg ?? est.skeletalMuscleKg,
        waterPct: parsed.waterPct ?? est.waterPct,
        impedanceOhm: null,
        bmrKcal: parsed.bmrKcal ?? est.bmrKcal,
        source: 'ai_vision_voice',
        note: parsed.note,
      });
      refreshUsageSummary();
      setAddWeightModalOpen(false);
    } catch (err: any) {
      Alert.alert('识别失败', err?.message || '请检查 API Key 或直接手动输入');
    } finally {
      setAiParsingWeight(false);
    }
  };

  const handleSaveManualWeight = async () => {
    const w = Number(manualWeightText);
    if (!Number.isFinite(w) || w < 25 || w > 230) {
      Alert.alert('请输入有效的体重公斤数（25 ~ 230 kg）');
      return;
    }
    const bf = manualFatText.trim() ? Number(manualFatText) : null;
    const est = estimateBodyComposition({
      weightKg: w,
      profile: bodyProfile,
      explicitBodyFatPct:
        bf !== null && Number.isFinite(bf) && bf > 3 && bf < 65 ? bf : null,
    });
    await addWeightRecordAction({
      date: selectedDate,
      weightKg: est.weightKg,
      bodyFatPct: est.bodyFatPct,
      bmi: est.bmi,
      fatFreeMassKg: est.fatFreeMassKg,
      skeletalMuscleKg: est.skeletalMuscleKg,
      waterPct: est.waterPct,
      impedanceOhm: null,
      bmrKcal: est.bmrKcal,
      source: 'manual',
      note: '手动记录',
    });
    setAddWeightModalOpen(false);
  };

  const handleDeleteRecordWithUndo = async (rec: BodyWeightRecord) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    await removeWeightRecordAction(rec.id);
    setDeletedWeightSnap(rec);
    undoAnim.setValue(0);
    Animated.spring(undoAnim, {
      toValue: 1,
      useNativeDriver: true,
      speed: 22,
      bounciness: 4,
    }).start();

    undoTimerRef.current = setTimeout(() => {
      Animated.timing(undoAnim, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }).start(() => setDeletedWeightSnap(null));
    }, 2800);
  };

  const handleWriteToAppleHealth = async (rec: BodyWeightRecord) => {
    try {
      await syncRecordToAppleHealthViaShortcut({
        record: rec,
        shortcutName: bodyProfile.appleHealthShortcutName,
      });
    } catch {
      Alert.alert(
        '未能唤起快捷指令',
        '请确认在真机上已安装系统「快捷指令」App，并按说明建好同名捷径。'
      );
    }
  };

  const currentWeightDisplay =
    latestRecord?.weightKg ?? bodyProfile.initialWeightKg;
  const diffToTarget =
    Math.round((currentWeightDisplay - bodyProfile.targetWeightKg) * 100) / 100;

  return (
    <View style={styles.screen}>
      {deletedWeightSnap && (
        <Animated.View
          style={[
            styles.undoWrap,
            {
              opacity: undoAnim,
              transform: [
                {
                  translateY: undoAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-24, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Pressable
            style={styles.undoBanner}
            onPress={async () => {
              if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
              const snap = deletedWeightSnap;
              setDeletedWeightSnap(null);
              await addWeightRecordAction(snap);
            }}
          >
            <Text style={styles.undoText} numberOfLines={1}>
              已删除 {deletedWeightSnap.date} 称重（{deletedWeightSnap.weightKg}
              kg）
            </Text>
            <View style={styles.undoPill}>
              <Ionicons name="arrow-undo" size={13} color="#0F172A" />
              <Text style={styles.undoPillText}>撤销</Text>
            </View>
          </Pressable>
        </Animated.View>
      )}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
      >
        {/* ==================== 1. 顶部体脂秤直连与核心体成分看板 ==================== */}
        <View style={styles.heroCard}>
          <View style={styles.heroTopRow}>
            <View>
              <Text style={styles.heroLabel}>
                {latestRecord
                  ? `最新实测体重 (${latestRecord.date})`
                  : '初始设定体重（待上秤）'}
              </Text>
              <View style={styles.weightBigRow}>
                <Text style={styles.weightBigText}>
                  {isWeighing && liveWeightKg !== null
                    ? liveWeightKg.toFixed(2)
                    : currentWeightDisplay}
                </Text>
                <Text style={styles.weightUnitText}>kg</Text>
                {latestSmoothedPoint && !isWeighing && (
                  <View style={styles.smoothBadge}>
                    <Text style={styles.smoothBadgeText}>
                      去水肿趋势 {latestSmoothedPoint.trendWeightKg}kg
                    </Text>
                  </View>
                )}
              </View>
              <Text style={styles.targetDiffText}>
                目标 {bodyProfile.targetWeightKg}kg ·{' '}
                {diffToTarget > 0
                  ? `距目标还需减 ${diffToTarget}kg`
                  : '已达成目标体重！'}
              </Text>
            </View>

            <Pressable
              style={styles.healthBridgeChip}
              onPress={() => {
                setShortcutNameText(bodyProfile.appleHealthShortcutName);
                setHealthBridgeModalOpen(true);
              }}
            >
              <Ionicons name="heart" size={14} color="#E11D48" />
              <Text style={styles.healthBridgeChipText}>苹果健康</Text>
            </Pressable>
          </View>

          {/* 4 项核心体成分网格 */}
          <View style={styles.compGrid}>
            <CompCell
              label="体脂率"
              value={
                latestRecord?.bodyFatPct !== null &&
                latestRecord?.bodyFatPct !== undefined
                  ? `${latestRecord.bodyFatPct}%`
                  : '--'
              }
            />
            <CompCell
              label="去脂体重"
              value={
                latestRecord?.fatFreeMassKg
                  ? `${latestRecord.fatFreeMassKg}kg`
                  : '--'
              }
            />
            <CompCell
              label="BMI"
              value={
                latestRecord?.bmi
                  ? String(latestRecord.bmi)
                  : String(
                      Math.round(
                        (currentWeightDisplay /
                          (bodyProfile.heightCm / 100) ** 2) *
                          10
                      ) / 10
                    )
              }
            />
            <CompCell
              label="基础代谢"
              value={`${dynamicGoalInfo.bmrKcal}`}
              unit="kcal"
            />
          </View>

          {/* 蓝牙实时测量状态面罩 */}
          {isWeighing ? (
            <View style={styles.liveBleBox}>
              <View style={styles.liveBleHeader}>
                <ActivityIndicator size="small" color="#16A34A" />
                <Text style={styles.liveBleTitle}>
                  {liveIsStable ? '体重已稳定 · 正在测阻抗' : '蓝牙连接采集中'}
                </Text>
                <Pressable
                  style={styles.cancelBleBtn}
                  onPress={() => {
                    bleSessionRef.current?.cancel();
                    setIsWeighing(false);
                    setLiveWeightKg(null);
                  }}
                >
                  <Text style={styles.cancelBleText}>停止</Text>
                </Pressable>
              </View>
              <Text style={styles.liveBleSub}>{bleStatusText}</Text>
            </View>
          ) : (
            <View style={styles.actionBtnGroup}>
              <Pressable
                style={styles.blePrimaryBtn}
                onPress={startRealBleWeighing}
              >
                <Ionicons name="bluetooth" size={18} color="#FFFFFF" />
                <Text style={styles.blePrimaryBtnText}>
                  蓝牙上秤直连 (AFU-WL-TZ-A1)
                </Text>
              </Pressable>

              <View style={styles.subActionRow}>
                {!nativeBleSupported && (
                  <Pressable
                    style={styles.simPreviewBtn}
                    onPress={startSimulatedWeighing}
                  >
                    <Ionicons name="flash-outline" size={15} color="#15803D" />
                    <Text style={styles.simPreviewBtnText}>
                      模拟上秤体验 (Expo Go)
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  style={styles.manualVoiceBtn}
                  onPress={openAddWeightSheet}
                >
                  <Ionicons name="mic-outline" size={16} color="#0F172A" />
                  <Text style={styles.manualVoiceBtnText}>
                    语音 / 阿福截图 / 手动记重
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>

        {/* ==================== 2. 水钠潴留 & 自适应真实代谢智能洞察 ==================== */}
        {diagnostics.sodiumRetentionAlert && (
          <View style={styles.retentionAlertCard}>
            <Ionicons name="water" size={20} color="#7C3AED" />
            <View style={{ flex: 1 }}>
              <Text style={styles.retentionAlertTitle}>
                水钠潴留智能识别（非真长胖）
              </Text>
              <Text style={styles.retentionAlertDesc}>
                {diagnostics.sodiumRetentionAlert}
              </Text>
            </View>
          </View>
        )}

        {diagnostics.adaptiveTdee && (
          <View style={styles.adaptiveCard}>
            <View style={styles.betweenRow}>
              <View style={[styles.rowGap6, { flex: 1, flexShrink: 1 }]}>
                <Ionicons name="analytics" size={18} color="#0284C7" />
                <Text style={[styles.adaptiveTitle, { flex: 1 }]}>
                  实测反推日常代谢：{diagnostics.adaptiveTdee.estimatedTdeeKcal}{' '}
                  kcal/天
                </Text>
              </View>
              {Math.abs(diagnostics.adaptiveTdee.diffFromCurrentTdee) >= 80 && (
                <Pressable
                  style={[styles.adoptTdeeBtn, { flexShrink: 0 }]}
                  onPress={() =>
                    updateBodyProfileAction({
                      ...bodyProfile,
                      calibratedRestTdeeKcal:
                        diagnostics.adaptiveTdee!.estimatedTdeeKcal,
                    })
                  }
                >
                  <Text style={styles.adoptTdeeBtnText}>采纳校准</Text>
                </Pressable>
              )}
            </View>
            <Text style={styles.adaptiveDesc}>
              {diagnostics.adaptiveTdee.suggestionText}
            </Text>
          </View>
        )}

        {/* ==================== 3. 7/30天「实测体重 + 去水肿平滑趋势」折线图 ==================== */}
        <View style={styles.card}>
          <View style={[styles.betweenRow, { flexWrap: 'wrap' }]}>
            <View style={styles.segBar}>
              <Pressable
                style={[
                  styles.segBtn,
                  metricTab === 'weight' && styles.segBtnActive,
                ]}
                onPress={() => setMetricTab('weight')}
              >
                <Text
                  style={[
                    styles.segBtnText,
                    metricTab === 'weight' && styles.segBtnTextActive,
                  ]}
                >
                  体重与平滑趋势
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.segBtn,
                  metricTab === 'bodyFat' && styles.segBtnActive,
                ]}
                onPress={() => setMetricTab('bodyFat')}
              >
                <Text
                  style={[
                    styles.segBtnText,
                    metricTab === 'bodyFat' && styles.segBtnTextActive,
                  ]}
                >
                  体脂率 %
                </Text>
              </Pressable>
            </View>

            <View style={styles.segBar}>
              {([7, 30] as const).map((n) => (
                <Pressable
                  key={n}
                  style={[
                    styles.segBtn,
                    rangeMode === n && styles.segBtnActive,
                  ]}
                  onPress={() => {
                    setRangeMode(n);
                    setChartWindow(n);
                  }}
                >
                  <Text
                    style={[
                      styles.segBtnText,
                      rangeMode === n && styles.segBtnTextActive,
                    ]}
                  >
                    近{n}天
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <NativeWeightTrendChart
            points={chartPoints}
            metric={metricTab}
            windowSize={chartWindow}
          />
        </View>

        {/* ==================== 4. 科学动态热量与碳水计算引擎（含休息日/运动日档位） ==================== */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={{ flex: 1, flexShrink: 1 }}>
              <View style={styles.rowGap6}>
                <Ionicons name="flame" size={18} color="#16A34A" />
                <Text style={styles.cardTitle} numberOfLines={1}>
                  动态热量与碳水引擎
                </Text>
              </View>
              <Text style={styles.cardDateSub}>
                {formatFriendlyDate(selectedDate)}
              </Text>
            </View>
            <Pressable
              style={[styles.editProfileChip, { flexShrink: 0 }]}
              onPress={openProfileEditor}
            >
              <Ionicons name="options-outline" size={14} color="#0F172A" />
              <Text style={styles.editProfileChipText}>身体档案</Text>
            </Pressable>
          </View>

          {/* 休息日 / 运动日 一键切换（不依赖手表虚高的消耗） */}
          <View style={styles.trainingToggleWrap}>
            <Pressable
              style={[
                styles.trainingOption,
                selectedDayTrainingMode === 'rest' &&
                  styles.trainingOptionRestActive,
              ]}
              onPress={() => setDayTrainingModeAction(selectedDate, 'rest')}
            >
              <Ionicons
                name="cafe-outline"
                size={15}
                color={
                  selectedDayTrainingMode === 'rest' ? '#0F172A' : '#64748B'
                }
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.trainingOptionText,
                  selectedDayTrainingMode === 'rest' && {
                    color: '#0F172A',
                    fontWeight: '800',
                  },
                ]}
              >
                休息日 (基准)
              </Text>
            </Pressable>

            <Pressable
              style={[
                styles.trainingOption,
                selectedDayTrainingMode === 'workout' &&
                  styles.trainingOptionWorkoutActive,
              ]}
              onPress={() => setDayTrainingModeAction(selectedDate, 'workout')}
            >
              <Ionicons
                name="barbell-outline"
                size={15}
                color={
                  selectedDayTrainingMode === 'workout' ? '#FFFFFF' : '#64748B'
                }
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.trainingOptionText,
                  selectedDayTrainingMode === 'workout' && {
                    color: '#FFFFFF',
                    fontWeight: '800',
                  },
                ]}
              >
                运动日 (+{bodyProfile.workoutExtraKcal} kcal)
              </Text>
            </Pressable>
          </View>

          {/* 透明公式计算推导框 */}
          <View style={styles.formulaBox}>
            <View style={styles.betweenRow}>
              <Text style={[styles.formulaTag, { flex: 1 }]}>
                {bodyProfile.autoSyncGoals
                  ? `公式：${dynamicGoalInfo.formulaName}`
                  : '当前已切为设置页手动固定目标'}
              </Text>
              {dynamicGoalInfo.usedCalibratedTdee && (
                <Pressable
                  onPress={() =>
                    updateBodyProfileAction({
                      ...bodyProfile,
                      calibratedRestTdeeKcal: null,
                    })
                  }
                >
                  <Text style={styles.resetCalibLink}>恢复理论TDEE</Text>
                </Pressable>
              )}
            </View>

            <Text style={styles.formulaEquation}>
              {bodyProfile.autoSyncGoals
                ? dynamicGoalInfo.equationText
                : `固定手动目标：${goals.dailyCalories} kcal/天`}
            </Text>

            <View style={styles.goalPillsRow}>
              <GoalMacroPill
                label="蛋白质"
                val={`${goals.dailyProtein}g`}
                sub={`${bodyProfile.proteinPerKg}g/kg`}
                color="#0284C7"
              />
              <GoalMacroPill
                label="目标碳水"
                val={`${goals.dailyCarbs}g`}
                sub={selectedDayTrainingMode === 'workout' ? '运动补糖' : '剩余配额'}
                color="#16A34A"
              />
              <GoalMacroPill
                label="必需脂肪"
                val={`${goals.dailyFat}g`}
                sub={`${bodyProfile.fatPerKg}g/kg`}
                color="#D97706"
              />
              <GoalMacroPill
                label="控钠上限"
                val={`${goals.dailySodium}`}
                sub="mg/天"
                color="#7C3AED"
              />
            </View>
          </View>
        </View>

        {/* ==================== 5. 历史称重明细 ==================== */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>
            称重与体脂历史（共 {weightLogs.length} 条）
          </Text>
          {weightLogs.length === 0 ? (
            <Text style={styles.emptyHistoryText}>
              还没有称重记录。踩上体脂秤点上方「蓝牙上秤直连」或语音说一句今日体重，系统就会自动生成去水肿平滑趋势线并动态校准碳水目标。
            </Text>
          ) : (
            weightLogs.slice(0, 25).map((rec) => (
              <View key={rec.id} style={styles.historyRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.rowGap6}>
                    <Text style={styles.historyWeight}>{rec.weightKg} kg</Text>
                    {rec.bodyFatPct !== null && (
                      <Text style={styles.historyFat}>
                        体脂 {rec.bodyFatPct}%
                      </Text>
                    )}
                    <View style={styles.sourceTag}>
                      <Text style={styles.sourceTagText}>
                        {SOURCE_LABELS[rec.source] || '记录'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.historyMeta}>
                    {rec.date}
                    {rec.fatFreeMassKg ? ` · 去脂 ${rec.fatFreeMassKg}kg` : ''}
                    {rec.note ? ` · ${rec.note}` : ''}
                  </Text>
                </View>

                <Pressable
                  style={styles.miniHealthSyncBtn}
                  onPress={() => handleWriteToAppleHealth(rec)}
                >
                  <Ionicons name="heart-outline" size={13} color="#E11D48" />
                  <Text style={styles.miniHealthSyncText}>写健康</Text>
                </Pressable>

                <Pressable
                  onPress={() => handleDeleteRecordWithUndo(rec)}
                  hitSlop={8}
                  style={{ paddingLeft: 6 }}
                >
                  <Ionicons name="trash-outline" size={17} color="#94A3B8" />
                </Pressable>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      {/* ==================== 弹窗 1：语音 / 蚂蚁阿福截图 / 手动记体重 ==================== */}
      <SwipeableSheetModal
        visible={addWeightModalOpen}
        onClose={() => setAddWeightModalOpen(false)}
        heightPercent={86}
      >
        <View style={styles.modalHeader}>
          <Pressable onPress={() => setAddWeightModalOpen(false)}>
            <Text style={styles.modalCloseText}>关闭</Text>
          </Pressable>
          <Text style={styles.modalTitle}>记录体重与体脂 ({selectedDate})</Text>
          <View style={{ width: 32 }} />
        </View>

        <SheetScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.modalScrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.aiWeightBox}>
            <Text style={styles.sectionSub}>
              方式一：语音报数（支持“公斤”或“斤”自动换算）或传蚂蚁阿福/华为运动健康截图
            </Text>
            <VoiceRecordButton
              label="按住说话（如：今早空腹 73.8 公斤，体脂 21.2）"
              onTranscribed={(txt) => {
                setAiWeightInput(txt);
                runAIExtractWeight(txt);
              }}
            />

            <Pressable
              style={styles.pickReportImgBtn}
              onPress={handlePickReportScreenshot}
            >
              <Ionicons name="image-outline" size={17} color="#15803D" />
              <Text style={styles.pickReportImgText}>
                {reportPhoto
                  ? '已选体脂报告截图（点击可重选）'
                  : '上传蚂蚁阿福 / 华为健康报告截图'}
              </Text>
            </Pressable>

            {reportPhoto && (
              <Image
                source={{ uri: reportPhoto.uri }}
                style={styles.reportPreviewImg}
              />
            )}

            <TextInput
              style={styles.aiTextInput}
              value={aiWeightInput}
              onChangeText={setAiWeightInput}
              placeholder="或输入文字：今天 147.6 斤，体脂 21%"
              placeholderTextColor="#94A3B8"
            />

            <Pressable
              style={[
                styles.aiParseBtn,
                !aiWeightInput.trim() &&
                  !reportPhoto &&
                  !aiParsingWeight && { backgroundColor: '#CBD5E1' },
              ]}
              disabled={
                (!aiWeightInput.trim() && !reportPhoto) || aiParsingWeight
              }
              onPress={() => runAIExtractWeight()}
            >
              {aiParsingWeight ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={styles.aiParseBtnText}>AI 自动提取并保存</Text>
              )}
            </Pressable>
          </View>

          <View style={styles.manualWeightBox}>
            <Text style={styles.sectionSub}>方式二：直接输入数字保存</Text>
            <View style={styles.twoColRow}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.inputLabel}>体重 (kg) *</Text>
                <TextInput
                  style={styles.numInput}
                  value={manualWeightText}
                  onChangeText={setManualWeightText}
                  keyboardType="decimal-pad"
                  placeholder="如 74.2"
                  placeholderTextColor="#94A3B8"
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.inputLabel}>体脂率 (% 可选)</Text>
                <TextInput
                  style={styles.numInput}
                  value={manualFatText}
                  onChangeText={setManualFatText}
                  keyboardType="decimal-pad"
                  placeholder="如 21.3"
                  placeholderTextColor="#94A3B8"
                />
              </View>
            </View>

            <Pressable
              style={styles.saveManualBtn}
              onPress={handleSaveManualWeight}
            >
              <Text style={styles.saveManualBtnText}>保存当日体重记录</Text>
            </Pressable>
          </View>
        </SheetScrollView>
      </SwipeableSheetModal>

      {/* ==================== 弹窗 2：身体档案与减脂目标公式参数 ==================== */}
      <SwipeableSheetModal
        visible={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        heightPercent={90}
      >
        <View style={styles.modalHeader}>
          <Pressable onPress={() => setProfileModalOpen(false)}>
            <Text style={styles.modalCloseText}>取消</Text>
          </Pressable>
          <Text style={styles.modalTitle}>身体档案与动态目标公式</Text>
          <Pressable onPress={saveProfileEditor}>
            <Text style={styles.modalSaveText}>保存</Text>
          </Pressable>
        </View>

        <SheetScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.modalScrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.switchCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.switchTitle}>
                随最新体重自动动态计算每日目标
              </Text>
              <Text style={styles.switchSub}>
                开启后，每次上秤或切换休息日/运动日，热量与碳水额度自动实时重算
              </Text>
            </View>
            <Switch
              value={editAutoSync}
              onValueChange={setEditAutoSync}
              trackColor={{ false: '#CBD5E1', true: '#16A34A' }}
            />
          </View>

          <View style={styles.twoColRow}>
            <Pressable
              style={[
                styles.sexBtn,
                editSex === 'male' && styles.sexBtnActive,
              ]}
              onPress={() => setEditSex('male')}
            >
              <Text
                style={[
                  styles.sexBtnText,
                  editSex === 'male' && { color: '#FFFFFF' },
                ]}
              >
                男生 (Male)
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.sexBtn,
                editSex === 'female' && styles.sexBtnActive,
              ]}
              onPress={() => setEditSex('female')}
            >
              <Text
                style={[
                  styles.sexBtnText,
                  editSex === 'female' && { color: '#FFFFFF' },
                ]}
              >
                女生 (Female)
              </Text>
            </Pressable>
          </View>

          <View style={styles.twoColRow}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>身高 (cm)</Text>
              <TextInput
                style={styles.numInput}
                value={editHeight}
                onChangeText={setEditHeight}
                keyboardType="numeric"
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>年龄 (岁)</Text>
              <TextInput
                style={styles.numInput}
                value={editAge}
                onChangeText={setEditAge}
                keyboardType="numeric"
              />
            </View>
          </View>

          <View style={styles.twoColRow}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>初始体重 (kg)</Text>
              <TextInput
                style={styles.numInput}
                value={editInitW}
                onChangeText={setEditInitW}
                keyboardType="decimal-pad"
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>目标体重 (kg)</Text>
              <TextInput
                style={styles.numInput}
                value={editTargetW}
                onChangeText={setEditTargetW}
                keyboardType="decimal-pad"
              />
            </View>
          </View>

          <Text style={styles.groupHeading}>日常基础活动档位（不含额外运动加餐）</Text>
          {(Object.keys(ACTIVITY_LEVEL_LABELS) as ActivityLevel[]).map(
            (lvl) => {
              const meta = ACTIVITY_LEVEL_LABELS[lvl];
              const active = editActivity === lvl;
              return (
                <Pressable
                  key={lvl}
                  style={[
                    styles.optionCard,
                    active && styles.optionCardActive,
                  ]}
                  onPress={() => setEditActivity(lvl)}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.optionTitle}>{meta.title}</Text>
                    <Text style={styles.optionSub}>{meta.subtitle}</Text>
                  </View>
                  {active && (
                    <Ionicons
                      name="checkmark-circle"
                      size={20}
                      color="#16A34A"
                    />
                  )}
                </Pressable>
              );
            }
          )}

          <Text style={styles.groupHeading}>期望每周减重速率</Text>
          <View style={styles.rateGrid}>
            {LOSS_RATE_OPTIONS.map((opt) => {
              const active = Math.abs(editLossRate - opt.rate) < 0.05;
              return (
                <Pressable
                  key={opt.rate}
                  style={[styles.rateCell, active && styles.rateCellActive]}
                  onPress={() => setEditLossRate(opt.rate)}
                >
                  <Text
                    style={[
                      styles.rateCellTitle,
                      active && { color: '#15803D' },
                    ]}
                  >
                    {opt.label} ({opt.rate}kg/周)
                  </Text>
                  <Text style={styles.rateCellSub}>{opt.sub}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.groupHeading}>三大营养素配比系数与运动日补贴</Text>
          <View style={styles.twoColRow}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>蛋白质 (g/kg体重)</Text>
              <TextInput
                style={styles.numInput}
                value={editProPerKg}
                onChangeText={setEditProPerKg}
                keyboardType="decimal-pad"
              />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.inputLabel}>脂肪 (g/kg体重)</Text>
              <TextInput
                style={styles.numInput}
                value={editFatPerKg}
                onChangeText={setEditFatPerKg}
                keyboardType="decimal-pad"
              />
            </View>
          </View>

          <View style={{ gap: 4 }}>
            <Text style={styles.inputLabel}>
              运动日额外热量补贴 (kcal · 85%自动补给碳水)
            </Text>
            <TextInput
              style={styles.numInput}
              value={editWorkoutKcal}
              onChangeText={setEditWorkoutKcal}
              keyboardType="numeric"
            />
          </View>

          <Pressable style={styles.saveManualBtn} onPress={saveProfileEditor}>
            <Text style={styles.saveManualBtnText}>保存档案并重算动态目标</Text>
          </Pressable>
        </SheetScrollView>
      </SwipeableSheetModal>

      {/* ==================== 弹窗 3：苹果健康快捷指令双向互通 ==================== */}
      <SwipeableSheetModal
        visible={healthBridgeModalOpen}
        onClose={() => setHealthBridgeModalOpen(false)}
        heightPercent={85}
      >
        <View style={styles.modalHeader}>
          <Pressable onPress={() => setHealthBridgeModalOpen(false)}>
            <Text style={styles.modalCloseText}>关闭</Text>
          </Pressable>
          <Text style={styles.modalTitle}>苹果健康 & 华为健康互通</Text>
          <View style={{ width: 32 }} />
        </View>

        <SheetScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.modalScrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {latestRecord && (
            <Pressable
              style={styles.blePrimaryBtn}
              onPress={() => handleWriteToAppleHealth(latestRecord)}
            >
              <Ionicons name="heart" size={18} color="#FFFFFF" />
              <Text style={styles.blePrimaryBtnText}>
                一键将最新称重 ({latestRecord.weightKg}kg) 写入苹果健康
              </Text>
            </Pressable>
          )}

          <View style={styles.manualWeightBox}>
            <Text style={styles.inputLabel}>对应的 iOS 快捷指令名称</Text>
            <View style={styles.twoColRow}>
              <TextInput
                style={[styles.numInput, { flex: 1, fontSize: 14 }]}
                value={shortcutNameText}
                onChangeText={setShortcutNameText}
              />
              <Pressable
                style={styles.saveShortcutBtn}
                onPress={async () => {
                  await updateBodyProfileAction({
                    ...bodyProfile,
                    appleHealthShortcutName:
                      shortcutNameText.trim() || '私厨食记写入健康',
                  });
                  Alert.alert('已保存快捷指令名称');
                }}
              >
                <Text style={styles.saveShortcutBtnText}>保存名称</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.guideBox}>
            <SimpleMarkdownText content={APPLE_HEALTH_SHORTCUT_SETUP_GUIDE} />
          </View>
        </SheetScrollView>
      </SwipeableSheetModal>
    </View>
  );
}

function CompCell({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit?: string;
}) {
  return (
    <View style={styles.compCell}>
      <Text style={styles.compLabel}>{label}</Text>
      <Text style={styles.compVal}>
        {value}
        {unit ? <Text style={styles.compUnit}> {unit}</Text> : null}
      </Text>
    </View>
  );
}

function GoalMacroPill({
  label,
  val,
  sub,
  color,
}: {
  label: string;
  val: string;
  sub: string;
  color: string;
}) {
  return (
    <View style={styles.goalPill}>
      <View style={[styles.goalColorDot, { backgroundColor: color }]} />
      <Text style={styles.goalPillLabel}>{label}</Text>
      <Text style={styles.goalPillVal}>{val}</Text>
      <Text style={styles.goalPillSub}>{sub}</Text>
    </View>
  );
}

/**
 * 纯原生轻量级折线图（零第三方图表库体积，同时绘制实测散点与 EMA 平滑去水肿趋势曲线）
 */
function NativeWeightTrendChart({
  points,
  metric,
}: {
  points: SmoothedWeightPoint[];
  metric: 'weight' | 'bodyFat';
  windowSize?: number;
}) {
  const [plotWidth, setPlotWidth] = useState(0);
  const plotHeight = 148;

  const validPoints = useMemo(() => {
    if (metric === 'bodyFat') {
      return points.filter(
        (p) => p.bodyFatPct !== null && p.bodyFatPct !== undefined
      );
    }
    return points;
  }, [points, metric]);

  if (validPoints.length === 0) {
    return (
      <View style={styles.chartEmpty}>
        <Ionicons name="trending-down-outline" size={32} color="#CBD5E1" />
        <Text style={styles.chartEmptyText}>
          {metric === 'bodyFat'
            ? '暂无体脂率数据（赤脚踩上阿福体脂秤或上传报告即可绘制）'
            : '记录至少 1 次体重后自动生成实测与去水肿平滑趋势图'}
        </Text>
      </View>
    );
  }

  const allValues: number[] = [];
  for (const p of validPoints) {
    if (metric === 'bodyFat') {
      allValues.push(p.bodyFatPct!);
    } else {
      allValues.push(p.rawWeightKg, p.trendWeightKg);
    }
  }

  const minRaw = Math.min(...allValues);
  const maxRaw = Math.max(...allValues);
  const pad = Math.max(0.4, (maxRaw - minRaw) * 0.22);
  const minVal = Math.round((minRaw - pad) * 10) / 10;
  const maxVal = Math.round((maxRaw + pad) * 10) / 10;
  const span = Math.max(0.5, maxVal - minVal);

  const getXY = (idx: number, val: number) => {
    const x =
      validPoints.length === 1
        ? plotWidth / 2
        : 12 +
          (idx / (validPoints.length - 1)) * Math.max(10, plotWidth - 24);
    const ratio = (val - minVal) / span;
    const y = plotHeight - 14 - ratio * (plotHeight - 28);
    return { x, y };
  };

  const primaryCoords = validPoints.map((p, i) =>
    getXY(i, metric === 'bodyFat' ? p.bodyFatPct! : p.trendWeightKg)
  );
  const rawWeightCoords =
    metric === 'weight'
      ? validPoints.map((p, i) => getXY(i, p.rawWeightKg))
      : [];

  const labelStep = Math.max(1, Math.ceil(validPoints.length / 6));

  return (
    <View style={{ gap: 8 }}>
      {metric === 'weight' && (
        <View style={styles.legendRow}>
          <View style={styles.rowGap4}>
            <View style={styles.legendTrendLine} />
            <Text style={styles.legendText}>7日去水肿平滑趋势</Text>
          </View>
          <View style={styles.rowGap4}>
            <View style={styles.legendRawDot} />
            <Text style={styles.legendText}>每日实测体重</Text>
          </View>
        </View>
      )}

      <View style={styles.chartRow}>
        <View style={styles.yAxisCol}>
          <Text style={styles.axisText}>{maxVal.toFixed(1)}</Text>
          <Text style={styles.axisText}>
            {((maxVal + minVal) / 2).toFixed(1)}
          </Text>
          <Text style={styles.axisText}>{minVal.toFixed(1)}</Text>
        </View>

        <View
          style={[styles.plotArea, { height: plotHeight }]}
          onLayout={(e) => setPlotWidth(e.nativeEvent.layout.width)}
        >
          {/* 水平参考网格线 */}
          <View style={[styles.gridLine, { top: 14 }]} />
          <View style={[styles.gridLine, { top: plotHeight / 2 }]} />
          <View style={[styles.gridLine, { top: plotHeight - 14 }]} />

          {plotWidth > 0 && (
            <>
              {/* 实测体重细虚线与散点 */}
              {metric === 'weight' &&
                rawWeightCoords.map((pt, idx) => {
                  const next = rawWeightCoords[idx + 1];
                  return (
                    <React.Fragment key={`raw_${idx}`}>
                      {next && (
                        <LineSegment
                          x1={pt.x}
                          y1={pt.y}
                          x2={next.x}
                          y2={next.y}
                          color="#CBD5E1"
                          thickness={1.5}
                        />
                      )}
                      <View
                        style={[
                          styles.rawDot,
                          { left: pt.x - 3.5, top: pt.y - 3.5 },
                        ]}
                      />
                    </React.Fragment>
                  );
                })}

              {/* 主趋势折线（去水肿平滑趋势或体脂率） */}
              {primaryCoords.map((pt, idx) => {
                const next = primaryCoords[idx + 1];
                const lineColor = metric === 'bodyFat' ? '#0284C7' : '#16A34A';
                return (
                  <React.Fragment key={`pri_${idx}`}>
                    {next && (
                      <LineSegment
                        x1={pt.x}
                        y1={pt.y}
                        x2={next.x}
                        y2={next.y}
                        color={lineColor}
                        thickness={2.6}
                      />
                    )}
                    <View
                      style={[
                        styles.trendDot,
                        {
                          left: pt.x - 4.5,
                          top: pt.y - 4.5,
                          borderColor: lineColor,
                        },
                      ]}
                    />
                  </React.Fragment>
                );
              })}
            </>
          )}
        </View>
      </View>

      {/* X 轴日期刻度 */}
      <View style={styles.xAxisRow}>
        {validPoints.map((p, idx) => {
          const show =
            idx === 0 ||
            idx === validPoints.length - 1 ||
            idx % labelStep === 0;
          return (
            <Text key={p.date} style={styles.axisText}>
              {show ? p.shortDate : ''}
            </Text>
          );
        })}
      </View>
    </View>
  );
}

function LineSegment({
  x1,
  y1,
  x2,
  y2,
  color,
  thickness,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  thickness: number;
}) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  const angleRad = Math.atan2(dy, dx);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;

  return (
    <View
      style={{
        position: 'absolute',
        width: length,
        height: thickness,
        backgroundColor: color,
        left: cx - length / 2,
        top: cy - thickness / 2,
        borderRadius: thickness / 2,
        transform: [{ rotateZ: `${angleRad}rad` }],
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  undoWrap: {
    position: 'absolute',
    top: 10,
    left: 16,
    right: 16,
    zIndex: 60,
  },
  undoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0F172A',
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  undoText: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
  },
  undoPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#4ADE80',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  undoPillText: {
    color: '#0F172A',
    fontSize: 12,
    fontWeight: '800',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 38,
    gap: 13,
  },
  heroCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 13,
  },
  heroTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  jinWarnChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FCD34D',
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 10,
  },
  jinWarnText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#92400E',
    lineHeight: 16,
  },
  cardDateSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
    marginLeft: 24,
  },
  heroLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  weightBigRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  weightBigText: {
    fontSize: 34,
    fontWeight: '800',
    color: '#0F172A',
  },
  weightUnitText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#64748B',
  },
  smoothBadge: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  smoothBadgeText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
  },
  targetDiffText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#16A34A',
    marginTop: 2,
  },
  healthBridgeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#FECDD3',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
  },
  healthBridgeChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#BE123C',
  },
  compGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  compCell: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 11,
    paddingVertical: 9,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 3,
  },
  compLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  compVal: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  compUnit: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
  },
  liveBleBox: {
    backgroundColor: '#F0FDF4',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#86EFAC',
    gap: 6,
  },
  liveBleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  liveBleTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: '#14532D',
  },
  cancelBleBtn: {
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  cancelBleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#DC2626',
  },
  liveBleSub: {
    fontSize: 12.5,
    color: '#15803D',
    lineHeight: 18,
  },
  actionBtnGroup: {
    gap: 8,
  },
  blePrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: '#16A34A',
    paddingVertical: 13,
    borderRadius: 14,
  },
  blePrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
  subActionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  simPreviewBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingVertical: 10,
    borderRadius: 12,
  },
  simPreviewBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  manualVoiceBtn: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#F1F5F9',
    paddingVertical: 10,
    borderRadius: 12,
  },
  manualVoiceBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  retentionAlertCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#F5F3FF',
    borderRadius: 15,
    padding: 13,
    borderWidth: 1,
    borderColor: '#DDD6FE',
  },
  retentionAlertTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#5B21B6',
  },
  retentionAlertDesc: {
    fontSize: 12.5,
    color: '#6D28D9',
    lineHeight: 18,
    marginTop: 3,
  },
  adaptiveCard: {
    backgroundColor: '#F0F9FF',
    borderRadius: 15,
    padding: 13,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    gap: 6,
  },
  adaptiveTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0369A1',
  },
  adaptiveDesc: {
    fontSize: 12.5,
    color: '#075985',
    lineHeight: 18,
  },
  adoptTdeeBtn: {
    backgroundColor: '#0284C7',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  adoptTdeeBtnText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  betweenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  rowGap6: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowGap4: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  segBar: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 2,
  },
  segBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  segBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  segBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  segBtnTextActive: {
    color: '#0F172A',
    fontWeight: '700',
  },
  chartEmpty: {
    paddingVertical: 28,
    alignItems: 'center',
    gap: 8,
  },
  chartEmptyText: {
    fontSize: 12.5,
    color: '#94A3B8',
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  legendTrendLine: {
    width: 14,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: '#16A34A',
  },
  legendRawDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#94A3B8',
  },
  legendText: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  chartRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 6,
  },
  yAxisCol: {
    width: 36,
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  axisText: {
    fontSize: 10.5,
    color: '#94A3B8',
    fontWeight: '600',
  },
  plotArea: {
    flex: 1,
    position: 'relative',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    overflow: 'hidden',
  },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E2E8F0',
  },
  rawDot: {
    position: 'absolute',
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#94A3B8',
  },
  trendDot: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: '#FFFFFF',
    borderWidth: 2.5,
  },
  xAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingLeft: 44,
    paddingRight: 6,
  },
  editProfileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  editProfileChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
  },
  trainingToggleWrap: {
    flexDirection: 'row',
    gap: 8,
  },
  trainingOption: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  trainingOptionRestActive: {
    backgroundColor: '#F1F5F9',
    borderColor: '#0F172A',
  },
  trainingOptionWorkoutActive: {
    backgroundColor: '#EA580C',
    borderColor: '#EA580C',
  },
  trainingOptionText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  formulaBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  formulaTag: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
  },
  resetCalibLink: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0284C7',
  },
  formulaEquation: {
    fontSize: 13,
    color: '#0F172A',
    fontWeight: '600',
  },
  goalPillsRow: {
    flexDirection: 'row',
    gap: 7,
    marginTop: 2,
  },
  goalPill: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 2,
  },
  goalColorDot: {
    width: 14,
    height: 3,
    borderRadius: 1.5,
    marginBottom: 2,
  },
  goalPillLabel: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
  goalPillVal: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  goalPillSub: {
    fontSize: 10,
    color: '#94A3B8',
  },
  emptyHistoryText: {
    fontSize: 13,
    color: '#94A3B8',
    lineHeight: 19,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    gap: 8,
  },
  historyWeight: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  historyFat: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  sourceTag: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  sourceTagText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#64748B',
  },
  historyMeta: {
    fontSize: 12,
    color: '#64748B',
  },
  miniHealthSyncBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFF1F2',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
  },
  miniHealthSyncText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#E11D48',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
  },
  modalTitle: {
    fontSize: 16.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  modalCloseText: {
    fontSize: 15,
    color: '#64748B',
  },
  modalSaveText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#16A34A',
  },
  modalScrollContent: {
    padding: 16,
    paddingBottom: 44,
    gap: 14,
  },
  aiWeightBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 10,
  },
  manualWeightBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  sectionSub: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E293B',
  },
  pickReportImgBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingVertical: 10,
    borderRadius: 11,
  },
  pickReportImgText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#15803D',
  },
  reportPreviewImg: {
    width: '100%',
    height: 150,
    borderRadius: 10,
    resizeMode: 'contain',
    backgroundColor: '#F8FAFC',
  },
  aiTextInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0F172A',
  },
  aiParseBtn: {
    backgroundColor: '#0F172A',
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  aiParseBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  inputLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
  },
  numInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  saveManualBtn: {
    backgroundColor: '#16A34A',
    paddingVertical: 13,
    borderRadius: 13,
    alignItems: 'center',
  },
  saveManualBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  switchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#F0FDF4',
    padding: 13,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  switchTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#14532D',
  },
  switchSub: {
    fontSize: 12,
    color: '#15803D',
    marginTop: 2,
  },
  sexBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 11,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  sexBtnActive: {
    backgroundColor: '#0F172A',
  },
  sexBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#475569',
  },
  groupHeading: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
    marginTop: 4,
  },
  optionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  optionCardActive: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  optionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  optionSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  rateGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  rateCell: {
    width: '48%',
    backgroundColor: '#FFFFFF',
    padding: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 2,
  },
  rateCellActive: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  rateCellTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  rateCellSub: {
    fontSize: 11.5,
    color: '#64748B',
  },
  saveShortcutBtn: {
    backgroundColor: '#0F172A',
    paddingHorizontal: 14,
    borderRadius: 10,
    justifyContent: 'center',
  },
  saveShortcutBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  guideBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
});
