import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  SheetHorizontalScroll,
  SheetScrollView,
  SwipeableSheetModal,
} from '../components/SwipeableSheetModal';
import { VoiceRecordButton } from '../components/VoiceRecordButton';
import { useApp } from '../context/AppContext';
import {
  exportFullBackupJson,
  getProviderApiKey,
  importFullBackupJson,
  loadCachedRemoteCatalog,
  saveProviderApiKey,
} from '../db/database';
import {
  fetchProviderAccountStats,
  fetchProviderModelsCatalog,
  recommendModelsWithAIAsync,
  testProviderChatConnection,
} from '../services/aiService';
import {
  AIModelRecommendation,
  AIProviderConfig,
  ProviderRemoteAccountInfo,
  RemoteModelMeta,
  RoutableTaskSlot,
  STTMode,
  TASK_SLOT_LABELS,
  TaskModelBinding,
} from '../types/models';
import { generateId } from '../utils/nutrition';

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatUsd(n: number): string {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(3)}`;
}

export function SettingsScreen() {
  const {
    goals,
    bodyProfile,
    providers,
    routing,
    usageSummary,
    refreshUsageSummary,
    resetUsageLogsAction,
    updateGoalsAction,
    updateBodyProfileAction,
    updateProvidersAction,
    updateRoutingAction,
    refreshAll,
  } = useApp();

  // API keys & remote account billing stats
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [showKeyMap, setShowKeyMap] = useState<Record<string, boolean>>({});
  const [busyProviderId, setBusyProviderId] = useState<string | null>(null);
  const [catalogMap, setCatalogMap] = useState<
    Record<string, RemoteModelMeta[]>
  >({});
  const [remoteBillingMap, setRemoteBillingMap] = useState<
    Record<string, ProviderRemoteAccountInfo>
  >({});
  const [refreshingBilling, setRefreshingBilling] = useState(false);

  // Searchable Model Picker Modal state
  const [pickerSlot, setPickerSlot] = useState<RoutableTaskSlot | null>(null);
  const [pickerProviderId, setPickerProviderId] = useState<string>('openrouter');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerModalityFilter, setPickerModalityFilter] = useState<
    'all' | 'starred' | 'vision' | 'audio'
  >('all');
  const [fetchingCatalogInModal, setFetchingCatalogInModal] = useState(false);

  // AI Smart Model Recommender state
  const [aiWishText, setAiWishText] = useState('');
  const [aiRecTargetProvId, setAiRecTargetProvId] = useState<string>(
    providers[0]?.id || 'openrouter'
  );
  const [aiRecommending, setAiRecommending] = useState(false);
  const [recommendations, setRecommendations] = useState<
    AIModelRecommendation[]
  >([]);
  const [adoptedMap, setAdoptedMap] = useState<Record<string, boolean>>({});

  // Daily goals form
  const [prevGoals, setPrevGoals] = useState(goals);
  const [calText, setCalText] = useState(String(goals.dailyCalories));
  const [proText, setProText] = useState(String(goals.dailyProtein));
  const [fatText, setFatText] = useState(String(goals.dailyFat));
  const [carbText, setCarbText] = useState(String(goals.dailyCarbs));
  const [sodText, setSodText] = useState(String(goals.dailySodium));

  if (goals !== prevGoals) {
    setPrevGoals(goals);
    setCalText(String(goals.dailyCalories));
    setProText(String(goals.dailyProtein));
    setFatText(String(goals.dailyFat));
    setCarbText(String(goals.dailyCarbs));
    setSodText(String(goals.dailySodium));
  }

  const loadKeysAndCatalogs = useCallback(async () => {
    const kMap: Record<string, string> = {};
    const cMap: Record<string, RemoteModelMeta[]> = {};
    for (const p of providers) {
      kMap[p.id] = await getProviderApiKey(p.id);
      cMap[p.id] = await loadCachedRemoteCatalog(p.id);
    }
    setApiKeys(kMap);
    setCatalogMap(cMap);
    return kMap;
  }, [providers]);

  const refreshRemoteAccountBillings = useCallback(
    async (explicitKeys?: Record<string, string>) => {
      setRefreshingBilling(true);
      try {
        await refreshUsageSummary();
        const kMap = explicitKeys || apiKeys;
        const nextBilling: Record<string, ProviderRemoteAccountInfo> = {};
        await Promise.all(
          providers.map(async (p) => {
            const key = kMap[p.id];
            if (!key) return;
            const info = await fetchProviderAccountStats(p, key);
            if (info) {
              nextBilling[p.id] = info;
            }
          })
        );
        setRemoteBillingMap((prev) => ({ ...prev, ...nextBilling }));
      } finally {
        setRefreshingBilling(false);
      }
    },
    [apiKeys, providers, refreshUsageSummary]
  );

  useEffect(() => {
    (async () => {
      const kMap = await loadKeysAndCatalogs();
      await refreshRemoteAccountBillings(kMap);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers.length]);

  const handleSaveKey = async (providerId: string, val: string) => {
    setApiKeys((prev) => ({ ...prev, [providerId]: val }));
    await saveProviderApiKey(providerId, val);
  };

  const handleProviderField = async (
    providerId: string,
    patch: Partial<AIProviderConfig>
  ) => {
    const next = providers.map((p) =>
      p.id === providerId ? { ...p, ...patch } : p
    );
    await updateProvidersAction(next);
  };

  const applyBindingForSlot = async (
    slot: RoutableTaskSlot,
    binding: TaskModelBinding
  ) => {
    // 同时将该模型加入对应服务商的精选模型池（置于顶部，最多保留 12 个精选，绝不堆积）
    const prov = providers.find((p) => p.id === binding.providerId);
    if (prov && !prov.models.includes(binding.model)) {
      const nextStarred = [binding.model, ...prov.models].slice(0, 12);
      await handleProviderField(prov.id, { models: nextStarred });
    }

    if (slot === 'stt') {
      const isOpenRouter = prov?.baseUrl.includes('openrouter.ai');
      await updateRoutingAction({
        ...routing,
        stt: {
          ...routing.stt,
          ...binding,
          mode: isOpenRouter ? 'chat_input_audio' : routing.stt.mode,
        },
      });
    } else {
      await updateRoutingAction({
        ...routing,
        [slot]: binding,
      });
    }
  };

  const openSearchPickerForSlot = async (slot: RoutableTaskSlot) => {
    const current = routing[slot];
    const provId = current?.providerId || providers[0]?.id || 'openrouter';
    setPickerSlot(slot);
    setPickerProviderId(provId);
    setPickerSearch('');
    setPickerModalityFilter(slot === 'vision' ? 'vision' : 'all');

    // 若该服务商还未缓存过云端模型目录，后台自动静默拉取最新目录供搜索
    const cached = catalogMap[provId] || [];
    const targetProv = providers.find((p) => p.id === provId);
    if (cached.length === 0 && targetProv) {
      setFetchingCatalogInModal(true);
      try {
        const fresh = await fetchProviderModelsCatalog(
          targetProv,
          apiKeys[provId]
        );
        setCatalogMap((prev) => ({ ...prev, [provId]: fresh }));
      } catch {
        // ignore silent prefetch failure
      } finally {
        setFetchingCatalogInModal(false);
      }
    }
  };

  const handleSyncCatalog = async (prov: AIProviderConfig, silent = false) => {
    if (!silent) setBusyProviderId(prov.id);
    else setFetchingCatalogInModal(true);
    try {
      const key = apiKeys[prov.id] || '';
      if (key) await saveProviderApiKey(prov.id, key);
      const catalog = await fetchProviderModelsCatalog(prov, key);
      setCatalogMap((prev) => ({ ...prev, [prov.id]: catalog }));
      if (!silent) {
        Alert.alert(
          '云端模型库已同步',
          `已缓存 ${catalog.length} 个最新模型，可在上方任意场景点击“搜索换模型”秒搜选用（不会污染精选列表）`
        );
      }
    } catch (err: any) {
      if (!silent) {
        Alert.alert('拉取目录提示', err?.message || '请检查 Base URL 与 API Key');
      }
    } finally {
      if (!silent) setBusyProviderId(null);
      else setFetchingCatalogInModal(false);
    }
  };

  const handleTestProvider = async (prov: AIProviderConfig) => {
    const testModel =
      routing.fallback.providerId === prov.id
        ? routing.fallback.model
        : prov.models[0];
    if (!testModel) {
      Alert.alert('请先为该服务商选择一个模型');
      return;
    }
    setBusyProviderId(prov.id);
    try {
      const key = apiKeys[prov.id] || '';
      await saveProviderApiKey(prov.id, key);
      const reply = await testProviderChatConnection(prov, testModel, key);
      await refreshRemoteAccountBillings({ ...apiKeys, [prov.id]: key });
      Alert.alert('连接成功', `模型 ${testModel} 响应：${reply}`);
    } catch (err: any) {
      Alert.alert('连接测试失败', err?.message || '请检查网络、URL 与 Key');
    } finally {
      setBusyProviderId(null);
    }
  };

  const runAIRecommender = async (explicitWish?: string) => {
    const wish = (explicitWish !== undefined ? explicitWish : aiWishText).trim();
    setAiRecommending(true);
    setAdoptedMap({});
    try {
      const recs = await recommendModelsWithAIAsync({
        userWish:
          wish ||
          '帮我从最新模型里推荐适合拍照识营养表、日常快速记餐和深度食谱分析的高性价比千问、DeepSeek、Grok模型',
        targetProviderId: aiRecTargetProvId,
        providers,
        routing,
      });
      setRecommendations(recs);
      const freshCat = await loadCachedRemoteCatalog(aiRecTargetProvId);
      setCatalogMap((prev) => ({ ...prev, [aiRecTargetProvId]: freshCat }));
      await refreshUsageSummary();
    } catch (err: any) {
      Alert.alert(
        'AI 选模请求失败',
        err?.message || '请确认已填入 API Key 并检查基座兜底模型'
      );
    } finally {
      setAiRecommending(false);
    }
  };

  const handleAdoptRecommendation = async (rec: AIModelRecommendation) => {
    await applyBindingForSlot(rec.targetSlot, {
      providerId: rec.providerId,
      model: rec.modelId,
    });
    setAdoptedMap((prev) => ({
      ...prev,
      [`${rec.targetSlot}_${rec.modelId}`]: true,
    }));
  };

  const handleAddCustomProvider = async () => {
    const newProv: AIProviderConfig = {
      id: generateId('prov'),
      name: '自定义 OpenAI 兼容站',
      baseUrl: 'https://api.openai.com/v1',
      models: ['deepseek-chat'],
    };
    await updateProvidersAction([...providers, newProv]);
  };

  const handleDeleteProvider = (prov: AIProviderConfig) => {
    if (providers.length <= 1) {
      Alert.alert('至少保留一个服务商');
      return;
    }
    Alert.alert('删除服务商', `确定删除「${prov.name}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          await saveProviderApiKey(prov.id, '');
          await updateProvidersAction(
            providers.filter((p) => p.id !== prov.id)
          );
        },
      },
    ]);
  };

  const handleSaveGoals = async () => {
    const nextGoals = {
      dailyCalories: Math.max(500, Number(calText) || 1750),
      dailyProtein: Math.max(10, Number(proText) || 110),
      dailyFat: Math.max(10, Number(fatText) || 55),
      dailyCarbs: Math.max(10, Number(carbText) || 200),
      dailySodium: Math.max(300, Number(sodText) || 2000),
    };
    if (bodyProfile.autoSyncGoals) {
      Alert.alert(
        '目标模式选择',
        '当前开启了「随体脂秤与休息/运动日自动动态算目标」。你是只想更新控钠上限（保留动态热量/碳水），还是关闭动态计算、改用上方填写的固定数值？',
        [
          {
            text: '仅更新控钠 (保留动态目标)',
            onPress: async () => {
              await updateGoalsAction(nextGoals, false);
              Alert.alert('已更新控钠上限', '热量与三大营养素继续跟随身体趋势自动重算');
            },
          },
          {
            text: '改用固定手动目标',
            onPress: async () => {
              await updateGoalsAction(nextGoals, true);
              Alert.alert('已切为固定目标', '可在「身体趋势」页随时重新开启科学动态计算');
            },
          },
          { text: '取消', style: 'cancel' },
        ]
      );
      return;
    }
    await updateGoalsAction(nextGoals, false);
    Alert.alert('已保存', '每日热量、营养素与控钠目标已更新');
  };

  // Searchable modal filtered list
  const activePickerProvider =
    providers.find((p) => p.id === pickerProviderId) || providers[0];

  const searchableModels = useMemo(() => {
    if (!activePickerProvider) return [];
    const starredSet = new Set(activePickerProvider.models);
    const remoteList = catalogMap[activePickerProvider.id] || [];
    const remoteMap = new Map(remoteList.map((m) => [m.id, m]));

    // 合并精选与云端目录，精选优先排最前
    const combined: (RemoteModelMeta & { isStarred: boolean })[] = [];
    for (const sid of activePickerProvider.models) {
      const meta = remoteMap.get(sid);
      combined.push({
        id: sid,
        name: meta?.name || sid,
        modality: meta?.modality,
        promptPricePerM: meta?.promptPricePerM,
        completionPricePerM: meta?.completionPricePerM,
        isStarred: true,
      });
    }
    for (const rm of remoteList) {
      if (!starredSet.has(rm.id)) {
        combined.push({ ...rm, isStarred: false });
      }
    }

    const q = pickerSearch.trim().toLowerCase();
    return combined
      .filter((m) => {
        if (pickerModalityFilter === 'starred' && !m.isStarred) return false;
        if (
          pickerModalityFilter === 'vision' &&
          !m.isStarred &&
          !(m.modality || '').includes('image') &&
          !/vl|vision|omni|qwen4|qwen3\.[5-9]|grok-4|v4\.1-flash/i.test(m.id)
        ) {
          return false;
        }
        if (
          pickerModalityFilter === 'audio' &&
          !(m.modality || '').includes('audio') &&
          !/omni|voice|whisper|audio|sensevoice/i.test(m.id)
        ) {
          return false;
        }
        if (
          q &&
          !m.id.toLowerCase().includes(q) &&
          !m.name.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .slice(0, 80);
  }, [
    activePickerProvider,
    catalogMap,
    pickerSearch,
    pickerModalityFilter,
  ]);

  const promptPct =
    usageSummary.totalTokens > 0
      ? Math.round(
          (usageSummary.totalPromptTokens / usageSummary.totalTokens) * 100
        )
      : 50;
  const maxModelTokens = Math.max(
    1,
    usageSummary.byModel[0]?.totalTokens || 1
  );

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.pageTitle}>AI 选模管家与账单看板</Text>
        <Text style={styles.pageSub}>
          由基座兜底模型保障高可用，支持实时搜索全量模型、语音智能荐模与 Token 账单统计。
        </Text>

        {/* ==================== 1. Token 消耗与真实账单可视化面板 ==================== */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.cardHeaderRow}>
              <Ionicons name="bar-chart" size={18} color="#16A34A" />
              <Text style={styles.cardTitle}>Key 账单与 Token 用量统计</Text>
            </View>
            <View style={styles.rowGap8}>
              <Pressable
                style={styles.miniActionBtn}
                onPress={() => refreshRemoteAccountBillings()}
              >
                {refreshingBilling ? (
                  <ActivityIndicator size="small" color="#15803D" />
                ) : (
                  <>
                    <Ionicons name="refresh" size={13} color="#15803D" />
                    <Text style={styles.miniActionText}>刷新账单</Text>
                  </>
                )}
              </Pressable>
              {usageSummary.totalCalls > 0 && (
                <Pressable
                  style={[styles.miniActionBtn, { backgroundColor: '#F1F5F9' }]}
                  onPress={() =>
                    Alert.alert('重置本地统计', '确定清空本地记录的 Token 统计吗？', [
                      { text: '取消', style: 'cancel' },
                      {
                        text: '清空',
                        style: 'destructive',
                        onPress: resetUsageLogsAction,
                      },
                    ])
                  }
                >
                  <Text style={[styles.miniActionText, { color: '#64748B' }]}>
                    清零
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          {/* 服务商官方真实账户账单/余额（OpenRouter / 硅基流动实时拉取） */}
          {Object.values(remoteBillingMap).map((info) => {
            const prov = providers.find((p) => p.id === info.providerId);
            const sym = info.currency === 'CNY' ? '¥' : '$';
            return (
              <View key={info.providerId} style={styles.remoteBillingBox}>
                <View style={styles.betweenRow}>
                  <Text style={styles.remoteProvName}>
                    {prov?.name || info.providerId} 官方实时账单
                  </Text>
                  {info.remainingBalance !== null &&
                    info.remainingBalance !== undefined && (
                      <Text style={styles.remoteBalanceBadge}>
                        剩余额度 {sym}
                        {info.remainingBalance.toFixed(3)}
                      </Text>
                    )}
                </View>
                <View style={styles.remoteMetricsRow}>
                  {info.totalUsage !== undefined && (
                    <Text style={styles.remoteMetricItem}>
                      Key 累计消费：{sym}
                      {info.totalUsage.toFixed(4)}
                    </Text>
                  )}
                  {info.todayUsage !== undefined && (
                    <Text style={styles.remoteMetricItem}>
                      今日：{sym}
                      {info.todayUsage.toFixed(4)}
                    </Text>
                  )}
                  {info.monthlyUsage !== undefined && (
                    <Text style={styles.remoteMetricItem}>
                      本月：{sym}
                      {info.monthlyUsage.toFixed(4)}
                    </Text>
                  )}
                </View>
              </View>
            );
          })}

          {/* 本 App 本地统计四宫格 */}
          <View style={styles.usageKpiGrid}>
            <View style={styles.usageKpiCell}>
              <Text style={styles.kpiLabel}>本机累计 Token</Text>
              <Text style={styles.kpiValue}>
                {formatTokenCount(usageSummary.totalTokens)}
              </Text>
              <Text style={styles.kpiSub}>共 {usageSummary.totalCalls} 次调用</Text>
            </View>
            <View style={styles.usageKpiCell}>
              <Text style={styles.kpiLabel}>今日消耗 Token</Text>
              <Text style={styles.kpiValue}>
                {formatTokenCount(usageSummary.todayTokens)}
              </Text>
              <Text style={styles.kpiSub}>
                今日约 {formatUsd(usageSummary.todayCostUsd)}
              </Text>
            </View>
            <View style={styles.usageKpiCell}>
              <Text style={styles.kpiLabel}>本机预估账单</Text>
              <Text style={[styles.kpiValue, { color: '#15803D' }]}>
                {formatUsd(usageSummary.totalEstimatedCostUsd)}
              </Text>
              <Text style={styles.kpiSub}>
                ≈ ¥{(usageSummary.totalEstimatedCostUsd * 7.25).toFixed(2)}
              </Text>
            </View>
          </View>

          {/* 输入 / 输出 Token 比例可视化条 */}
          {usageSummary.totalTokens > 0 && (
            <View style={{ gap: 6 }}>
              <View style={styles.betweenRow}>
                <Text style={styles.barLegend}>
                  输入 {formatTokenCount(usageSummary.totalPromptTokens)} ({promptPct}
                  %)
                </Text>
                <Text style={styles.barLegend}>
                  输出 {formatTokenCount(usageSummary.totalCompletionTokens)} (
                  {100 - promptPct}%)
                </Text>
              </View>
              <View style={styles.dualBarTrack}>
                <View
                  style={[styles.dualBarPrompt, { width: `${promptPct}%` }]}
                />
                <View
                  style={[
                    styles.dualBarCompletion,
                    { width: `${100 - promptPct}%` },
                  ]}
                />
              </View>

              {/* 按模型消耗条形图 */}
              <View style={styles.modelBarsWrap}>
                {usageSummary.byModel.slice(0, 5).map((row) => {
                  const wPct = Math.max(
                    6,
                    Math.round((row.totalTokens / maxModelTokens) * 100)
                  );
                  return (
                    <View
                      key={`${row.providerId}_${row.model}`}
                      style={styles.modelBarItem}
                    >
                      <View style={styles.betweenRow}>
                        <Text style={styles.modelBarName} numberOfLines={1}>
                          {row.model}
                        </Text>
                        <Text style={styles.modelBarMeta}>
                          {formatTokenCount(row.totalTokens)} ·{' '}
                          {formatUsd(row.costUsd)} ({row.calls}次)
                        </Text>
                      </View>
                      <View style={styles.singleBarTrack}>
                        <View
                          style={[styles.singleBarFill, { width: `${wPct}%` }]}
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </View>

        {/* ==================== 2. AI 语音智能选模与一键采纳助手 ==================== */}
        <View style={styles.aiAdvisorCard}>
          <View style={styles.cardHeaderRow}>
            <Ionicons name="sparkles" size={18} color="#15803D" />
            <Text style={[styles.cardTitle, { color: '#14532D' }]}>
              AI 智能选模管家（语音说需求，逐条采纳）
            </Text>
          </View>
          <Text style={styles.aiAdvisorSub}>
            基于你的基座兜底模型（{routing.fallback.model.split('/').pop()}），自动拉取服务商最新模型库并按你的偏好推荐，点「采纳」即刻生效。
          </Text>

          {providers.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 6 }}
            >
              {providers.map((p) => {
                const active = aiRecTargetProvId === p.id;
                return (
                  <Pressable
                    key={p.id}
                    style={[
                      styles.provTargetChip,
                      active && styles.provTargetChipActive,
                    ]}
                    onPress={() => setAiRecTargetProvId(p.id)}
                  >
                    <Text
                      style={[
                        styles.provTargetChipText,
                        active && { color: '#FFFFFF' },
                      ]}
                    >
                      搜 {p.name.split(' ')[0]}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          <View style={styles.aiInputRow}>
            <TextInput
              style={styles.aiWishInput}
              value={aiWishText}
              onChangeText={setAiWishText}
              placeholder="例如：推荐最新的千问识图、DeepSeek快速模型和Grok顾问，便宜好用"
              placeholderTextColor="#94A3B8"
              multiline
            />
            <VoiceRecordButton
              compact
              onTranscribed={(txt) => {
                const merged = aiWishText ? `${aiWishText} ${txt}` : txt;
                setAiWishText(merged);
                runAIRecommender(merged);
              }}
            />
          </View>

          <Pressable
            style={[styles.aiRecBtn, aiRecommending && { opacity: 0.7 }]}
            onPress={() => runAIRecommender()}
            disabled={aiRecommending}
          >
            {aiRecommending ? (
              <View style={styles.rowGap8}>
                <ActivityIndicator size="small" color="#FFFFFF" />
                <Text style={styles.aiRecBtnText}>
                  正在实时扫描最新模型目录并分析...
                </Text>
              </View>
            ) : (
              <View style={styles.rowGap8}>
                <Ionicons name="compass-outline" size={17} color="#FFFFFF" />
                <Text style={styles.aiRecBtnText}>让 AI 帮我筛选并推荐最新模型</Text>
              </View>
            )}
          </Pressable>

          {recommendations.length > 0 && (
            <View style={styles.recList}>
              {recommendations.map((rec, idx) => {
                const key = `${rec.targetSlot}_${rec.modelId}`;
                const adopted = Boolean(adoptedMap[key]);
                return (
                  <View key={`${key}_${idx}`} style={styles.recItemCard}>
                    <View style={styles.betweenRow}>
                      <View style={styles.recSlotBadge}>
                        <Text style={styles.recSlotBadgeText}>
                          建议用于：{TASK_SLOT_LABELS[rec.targetSlot]}
                        </Text>
                      </View>
                      {rec.priceTag ? (
                        <Text style={styles.recPriceText}>{rec.priceTag}</Text>
                      ) : null}
                    </View>

                    <Text style={styles.recModelId}>{rec.modelId}</Text>
                    <Text style={styles.recReason}>{rec.reason}</Text>

                    <Pressable
                      style={[
                        styles.adoptBtn,
                        adopted && styles.adoptBtnDone,
                      ]}
                      onPress={() => handleAdoptRecommendation(rec)}
                    >
                      <Ionicons
                        name={adopted ? 'checkmark-circle' : 'add-circle-outline'}
                        size={16}
                        color={adopted ? '#15803D' : '#FFFFFF'}
                      />
                      <Text
                        style={[
                          styles.adoptBtnText,
                          adopted && { color: '#15803D' },
                        ]}
                      >
                        {adopted
                          ? `已应用到「${TASK_SLOT_LABELS[rec.targetSlot]}」`
                          : `采纳并绑定到「${TASK_SLOT_LABELS[rec.targetSlot]}」`}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* ==================== 3. 五场景路由（含基座兜底 + 点击弹出实时搜索框） ==================== */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Ionicons name="git-branch-outline" size={18} color="#16A34A" />
            <Text style={styles.cardTitle}>分场景模型配置（点击即可搜索切换）</Text>
          </View>

          <SlotRow
            badge="保底核心"
            badgeColor="#FEF3C7"
            badgeTextColor="#B45309"
            title="系统基座兜底模型 (Fallback)"
            subtitle="推荐 DeepSeek V4.1 Flash：当任何主模型报错/限流时自动无缝接管，同时驱动 AI 选模管家"
            binding={routing.fallback}
            providers={providers}
            onPress={() => openSearchPickerForSlot('fallback')}
          />

          <SlotRow
            title="1. 拍照识营养表 (Vision 识图)"
            subtitle="推荐千问 Qwen4-35B-A3B / Qwen4-Max 或 DeepSeek V4.1 Flash（均支持识图）"
            binding={routing.vision}
            providers={providers}
            onPress={() => openSearchPickerForSlot('vision')}
          />

          <SlotRow
            title="2. 语音一句话记餐 (快速解析)"
            subtitle="推荐 DeepSeek V4.1 Flash，极速便宜匹配你的厨房食材库"
            binding={routing.fastParse}
            providers={providers}
            onPress={() => openSearchPickerForSlot('fastParse')}
          />

          <SlotRow
            title="3. AI 营养与食谱顾问 (深度分析)"
            subtitle="推荐 Grok 4.7 / Qwen4-Max / DeepSeek V4 Pro（对话窗口顶部也可临时秒切）"
            binding={routing.deepAnalysis}
            providers={providers}
            onPress={() => openSearchPickerForSlot('deepAnalysis')}
          />

          <SlotRow
            title="4. 语音转文字 (App 内录音识别)"
            subtitle="OpenRouter 推荐 qwen/qwen3.8-omni-flash（音频直传）；硅基流动推荐 SenseVoiceSmall"
            binding={routing.stt}
            providers={providers}
            onPress={() => openSearchPickerForSlot('stt')}
          />

          <View style={styles.sttModeRow}>
            <Text style={styles.sttModeLabel}>语音传输方式：</Text>
            {(
              [
                { key: 'chat_input_audio', label: '多模态音频直传 (OpenRouter 通用)' },
                {
                  key: 'whisper_transcription',
                  label: '/audio/transcriptions (硅基流动)',
                },
              ] as { key: STTMode; label: string }[]
            ).map((opt) => {
              const active = routing.stt.mode === opt.key;
              return (
                <Pressable
                  key={opt.key}
                  style={[styles.modeChip, active && styles.modeChipActive]}
                  onPress={() =>
                    updateRoutingAction({
                      ...routing,
                      stt: { ...routing.stt, mode: opt.key },
                    })
                  }
                >
                  <Text
                    style={[
                      styles.modeChipText,
                      active && styles.modeChipTextActive,
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* ==================== 4. API 服务商与密钥 ==================== */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeading}>API 服务商与密钥</Text>
          <Pressable
            style={styles.addProvBtn}
            onPress={handleAddCustomProvider}
          >
            <Ionicons name="add" size={16} color="#15803D" />
            <Text style={styles.addProvText}>新增服务商</Text>
          </Pressable>
        </View>

        {providers.map((prov) => {
          const keyVal = apiKeys[prov.id] || '';
          const visible = Boolean(showKeyMap[prov.id]);
          const isBusy = busyProviderId === prov.id;
          const cachedCount = (catalogMap[prov.id] || []).length;

          return (
            <View key={prov.id} style={styles.card}>
              <View style={styles.provTopRow}>
                <TextInput
                  style={styles.provNameInput}
                  value={prov.name}
                  onChangeText={(txt) =>
                    handleProviderField(prov.id, { name: txt })
                  }
                />
                <Pressable
                  onPress={() => handleDeleteProvider(prov)}
                  hitSlop={10}
                >
                  <Ionicons name="trash-outline" size={18} color="#94A3B8" />
                </Pressable>
              </View>

              <Text style={styles.fieldLabel}>Base URL</Text>
              <TextInput
                style={styles.input}
                value={prov.baseUrl}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(txt) =>
                  handleProviderField(prov.id, { baseUrl: txt })
                }
              />

              <Text style={styles.fieldLabel}>API Key</Text>
              <View style={styles.keyInputRow}>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  value={keyVal}
                  secureTextEntry={!visible}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="粘贴 sk-... 或 API 密钥（自动加密保存）"
                  placeholderTextColor="#94A3B8"
                  onChangeText={(txt) => handleSaveKey(prov.id, txt)}
                />
                <Pressable
                  style={styles.eyeBtn}
                  onPress={() =>
                    setShowKeyMap((prev) => ({ ...prev, [prov.id]: !visible }))
                  }
                >
                  <Ionicons
                    name={visible ? 'eye-off-outline' : 'eye-outline'}
                    size={19}
                    color="#64748B"
                  />
                </Pressable>
              </View>

              <View style={styles.provBtnRow}>
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => handleSyncCatalog(prov, false)}
                  disabled={isBusy}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color="#0F172A" />
                  ) : (
                    <Text style={styles.secondaryBtnText}>
                      同步云端模型库{cachedCount > 0 ? ` (${cachedCount})` : ''}
                    </Text>
                  )}
                </Pressable>
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => handleTestProvider(prov)}
                  disabled={isBusy}
                >
                  <Text style={styles.secondaryBtnText}>测试连接 & 查账单</Text>
                </Pressable>
              </View>
            </View>
          );
        })}

        {/* ==================== 5. 每日营养与控钠参考目标 ==================== */}
        <View style={styles.card}>
          <View style={styles.betweenRow}>
            <View style={styles.cardHeaderRow}>
              <Ionicons name="flame-outline" size={18} color="#16A34A" />
              <Text style={styles.cardTitle}>每日摄入参考目标</Text>
            </View>
            <Pressable
              style={[
                styles.miniActionBtn,
                !bodyProfile.autoSyncGoals && { backgroundColor: '#F1F5F9' },
              ]}
              onPress={() =>
                updateBodyProfileAction({
                  ...bodyProfile,
                  autoSyncGoals: !bodyProfile.autoSyncGoals,
                })
              }
            >
              <Text
                style={[
                  styles.miniActionText,
                  !bodyProfile.autoSyncGoals && { color: '#64748B' },
                ]}
              >
                {bodyProfile.autoSyncGoals ? '✓ 动态公式同步中' : '开启科学动态目标'}
              </Text>
            </Pressable>
          </View>
          <Text style={styles.backupDesc}>
            {bodyProfile.autoSyncGoals
              ? '当前热量、蛋白、脂肪、碳水由「身体趋势」页按你的身高年龄、最新体脂秤体重及休息日/运动日档位自动计算。'
              : '当前使用手动固定目标；点击右上角可开启随体脂秤体重自动重算。'}
          </Text>

          <View style={styles.goalGrid}>
            <View style={styles.goalCell}>
              <Text style={styles.fieldLabel}>每日热量 (kcal)</Text>
              <TextInput
                style={styles.input}
                value={calText}
                onChangeText={setCalText}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.goalCell}>
              <Text style={styles.fieldLabel}>每日控钠上限 (mg)</Text>
              <TextInput
                style={styles.input}
                value={sodText}
                onChangeText={setSodText}
                keyboardType="numeric"
              />
            </View>
          </View>

          <View style={styles.goalGrid}>
            <View style={styles.goalCell}>
              <Text style={styles.fieldLabel}>蛋白质 (g)</Text>
              <TextInput
                style={styles.input}
                value={proText}
                onChangeText={setProText}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.goalCell}>
              <Text style={styles.fieldLabel}>脂肪 (g)</Text>
              <TextInput
                style={styles.input}
                value={fatText}
                onChangeText={setFatText}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.goalCell}>
              <Text style={styles.fieldLabel}>碳水 (g)</Text>
              <TextInput
                style={styles.input}
                value={carbText}
                onChangeText={setCarbText}
                keyboardType="numeric"
              />
            </View>
          </View>

          <Pressable style={styles.primarySaveBtn} onPress={handleSaveGoals}>
            <Text style={styles.primarySaveText}>保存每日目标</Text>
          </Pressable>
        </View>

        {/* ==================== 6. 本地数据 JSON 备份导出与导入 ==================== */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Ionicons
              name="shield-checkmark-outline"
              size={18}
              color="#0284C7"
            />
            <Text style={styles.cardTitle}>本地数据防丢备份与迁移</Text>
          </View>
          <Text style={styles.backupDesc}>
            导出内容已包含：加密后的全部 API Key、AI 模型路由配置、厨房食材、常用菜谱、随手备忘与饮食历史。独立安装包下支持在微信或“文件”里对 `.json` 选择「用其他应用打开 → 私厨食记」直接弹窗导入。
          </Text>
          <View style={styles.provBtnRow}>
            <Pressable
              style={styles.backupExportBtn}
              onPress={async () => {
                try {
                  await exportFullBackupJson();
                } catch (e: any) {
                  Alert.alert('导出失败', e?.message);
                }
              }}
            >
              <Ionicons name="share-outline" size={17} color="#FFFFFF" />
              <Text style={styles.backupExportText}>导出全量 JSON（含加密 Key）</Text>
            </Pressable>
            <Pressable
              style={styles.backupImportBtn}
              onPress={async () => {
                try {
                  const res = await importFullBackupJson();
                  if (res) {
                    await refreshAll();
                    const kMap = await loadKeysAndCatalogs();
                    await refreshRemoteAccountBillings(kMap);
                    Alert.alert(
                      '全量恢复成功',
                      `已恢复 ${res.ingredientsCount} 项食材、${res.daysCount} 天饮食记录、${res.memosCount} 条备忘，并自动还原 ${res.keysRestoredCount} 个加密 API Key 及模型配置`
                    );
                  }
                } catch (e: any) {
                  Alert.alert('导入失败', e?.message);
                }
              }}
            >
              <Ionicons name="download-outline" size={17} color="#0F172A" />
              <Text style={styles.backupImportText}>导入 JSON 恢复</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      {/* ==================== 实时搜索选模弹窗（统一左右滑与轻拉手势退出） ==================== */}
      <SwipeableSheetModal
        visible={pickerSlot !== null}
        onClose={() => setPickerSlot(null)}
        heightPercent={92}
      >
        <View style={styles.pickerModal}>
          <View style={styles.pickerHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.pickerTitle}>
                选择模型 · {pickerSlot ? TASK_SLOT_LABELS[pickerSlot] : ''}
              </Text>
              <Text style={styles.pickerSub}>
                支持搜索全量最新模型，或直接输入任意模型 ID 应用
              </Text>
            </View>
            <Pressable
              style={styles.pickerCloseBtn}
              onPress={() => setPickerSlot(null)}
            >
              <Text style={styles.pickerCloseText}>关闭</Text>
            </Pressable>
          </View>

          {/* 服务商切换 */}
          <View style={styles.pickerProvBar}>
            <SheetHorizontalScroll contentContainerStyle={{ gap: 8 }}>
              {providers.map((p) => {
                const active = p.id === pickerProviderId;
                return (
                  <Pressable
                    key={p.id}
                    style={[
                      styles.pickerProvTab,
                      active && styles.pickerProvTabActive,
                    ]}
                    onPress={async () => {
                      setPickerProviderId(p.id);
                      if ((catalogMap[p.id] || []).length === 0) {
                        await handleSyncCatalog(p, true);
                      }
                    }}
                  >
                    <Text
                      style={[
                        styles.pickerProvTabText,
                        active && { color: '#FFFFFF' },
                      ]}
                    >
                      {p.name}
                    </Text>
                  </Pressable>
                );
              })}
            </SheetHorizontalScroll>
          </View>

          {/* 搜索框 + 同步按钮 */}
          <View style={styles.pickerSearchArea}>
            <View style={styles.pickerSearchBox}>
              <Ionicons name="search" size={17} color="#64748B" />
              <TextInput
                style={styles.pickerSearchInput}
                value={pickerSearch}
                onChangeText={setPickerSearch}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="搜 deepseek / qwen4 / omni / grok / free..."
                placeholderTextColor="#94A3B8"
              />
              {pickerSearch.length > 0 && (
                <Pressable onPress={() => setPickerSearch('')}>
                  <Ionicons name="close-circle" size={18} color="#94A3B8" />
                </Pressable>
              )}
            </View>
            {activePickerProvider && (
              <Pressable
                style={styles.syncMiniBtn}
                onPress={() => handleSyncCatalog(activePickerProvider, true)}
                disabled={fetchingCatalogInModal}
              >
                {fetchingCatalogInModal ? (
                  <ActivityIndicator size="small" color="#15803D" />
                ) : (
                  <Ionicons name="cloud-download-outline" size={19} color="#15803D" />
                )}
              </Pressable>
            )}
          </View>

          {/* 能力筛选胶囊 */}
          <View style={styles.filterChipsRow}>
            {(
              [
                { key: 'all', label: '全部模型' },
                { key: 'starred', label: '精选常用' },
                { key: 'vision', label: '支持识图 (Vision)' },
                { key: 'audio', label: '支持语音 (Audio)' },
              ] as const
            ).map((f) => {
              const active = pickerModalityFilter === f.key;
              return (
                <Pressable
                  key={f.key}
                  style={[
                    styles.modFilterChip,
                    active && styles.modFilterChipActive,
                  ]}
                  onPress={() => setPickerModalityFilter(f.key)}
                >
                  <Text
                    style={[
                      styles.modFilterText,
                      active && { color: '#15803D', fontWeight: '700' },
                    ]}
                  >
                    {f.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* 若手动输入了自定义模型 ID（如火山 ep-xxx），允许直接一键使用 */}
          {pickerSearch.trim().length > 0 &&
            activePickerProvider &&
            pickerSlot && (
              <Pressable
                style={styles.useCustomIdBar}
                onPress={async () => {
                  await applyBindingForSlot(pickerSlot, {
                    providerId: activePickerProvider.id,
                    model: pickerSearch.trim(),
                  });
                  setPickerSlot(null);
                }}
              >
                <Ionicons name="return-down-forward" size={16} color="#15803D" />
                <Text style={styles.useCustomIdText}>
                  直接使用输入的模型 ID：「{pickerSearch.trim()}」
                </Text>
              </Pressable>
            )}

          <SheetScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.pickerListContent}
            keyboardShouldPersistTaps="handled"
          >
            {searchableModels.map((m) => {
              const currentBinding = pickerSlot ? routing[pickerSlot] : null;
              const isSelected =
                currentBinding?.providerId === activePickerProvider?.id &&
                currentBinding?.model === m.id;
              const hasVision = (m.modality || '').includes('image');
              const hasAudio = (m.modality || '').includes('audio');

              return (
                <Pressable
                  key={m.id}
                  style={[
                    styles.pickerModelRow,
                    isSelected && styles.pickerModelRowSelected,
                  ]}
                  onPress={async () => {
                    if (!pickerSlot || !activePickerProvider) return;
                    await applyBindingForSlot(pickerSlot, {
                      providerId: activePickerProvider.id,
                      model: m.id,
                    });
                    setPickerSlot(null);
                  }}
                >
                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={styles.rowWrapGap6}>
                      {m.isStarred && (
                        <View style={styles.starBadge}>
                          <Text style={styles.starBadgeText}>精选</Text>
                        </View>
                      )}
                      {hasVision && (
                        <View style={styles.capBadgeVision}>
                          <Text style={styles.capBadgeVisionText}>识图</Text>
                        </View>
                      )}
                      {hasAudio && (
                        <View style={styles.capBadgeAudio}>
                          <Text style={styles.capBadgeAudioText}>音频</Text>
                        </View>
                      )}
                      <Text style={styles.pickerModelId}>{m.id}</Text>
                    </View>
                    <Text style={styles.pickerModelSub}>
                      {m.name !== m.id ? `${m.name} · ` : ''}
                      {m.promptPricePerM !== undefined
                        ? `输入 $${m.promptPricePerM}/M · 输出 $${m.completionPricePerM ?? '?'}/M`
                        : '点击即可绑定到当前场景'}
                    </Text>
                  </View>
                  {isSelected && (
                    <Ionicons
                      name="checkmark-circle"
                      size={22}
                      color="#16A34A"
                    />
                  )}
                </Pressable>
              );
            })}
          </SheetScrollView>
        </View>
      </SwipeableSheetModal>
    </View>
  );
}

function SlotRow({
  badge,
  badgeColor,
  badgeTextColor,
  title,
  subtitle,
  binding,
  providers,
  onPress,
}: {
  badge?: string;
  badgeColor?: string;
  badgeTextColor?: string;
  title: string;
  subtitle: string;
  binding: TaskModelBinding;
  providers: AIProviderConfig[];
  onPress: () => void;
}) {
  const currentProv =
    providers.find((p) => p.id === binding.providerId) || providers[0];

  return (
    <View style={styles.routeBlock}>
      <View style={styles.rowWrapGap6}>
        {badge && (
          <View
            style={[
              styles.slotBadge,
              { backgroundColor: badgeColor || '#DCFCE7' },
            ]}
          >
            <Text
              style={[
                styles.slotBadgeText,
                { color: badgeTextColor || '#15803D' },
              ]}
            >
              {badge}
            </Text>
          </View>
        )}
        <Text style={styles.routeTitle}>{title}</Text>
      </View>
      <Text style={styles.routeSub}>{subtitle}</Text>

      <Pressable style={styles.routePickerBtn} onPress={onPress}>
        <View style={{ flex: 1 }}>
          <Text style={styles.routePickerText} numberOfLines={1}>
            [{currentProv?.name.split(' ')[0]}] {binding.model}
          </Text>
        </View>
        <View style={styles.searchSwitchTag}>
          <Ionicons name="search" size={13} color="#15803D" />
          <Text style={styles.searchSwitchText}>搜索换模型</Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  content: {
    padding: 16,
    paddingBottom: 44,
    gap: 14,
  },
  pageTitle: {
    fontSize: 21,
    fontWeight: '800',
    color: '#0F172A',
  },
  pageSub: {
    fontSize: 12.5,
    color: '#64748B',
    lineHeight: 18,
    marginTop: -6,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 11,
  },
  betweenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  rowGap8: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowWrapGap6: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  miniActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  miniActionText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
  },
  remoteBillingBox: {
    backgroundColor: '#F0FDF4',
    borderRadius: 12,
    padding: 11,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 5,
  },
  remoteProvName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#14532D',
  },
  remoteBalanceBadge: {
    fontSize: 12,
    fontWeight: '800',
    color: '#15803D',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  remoteMetricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  remoteMetricItem: {
    fontSize: 12,
    color: '#166534',
    fontWeight: '600',
  },
  usageKpiGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  usageKpiCell: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    gap: 2,
  },
  kpiLabel: {
    fontSize: 11,
    color: '#64748B',
    fontWeight: '600',
  },
  kpiValue: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  kpiSub: {
    fontSize: 10.5,
    color: '#94A3B8',
  },
  barLegend: {
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '600',
  },
  dualBarTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#E2E8F0',
    flexDirection: 'row',
    overflow: 'hidden',
  },
  dualBarPrompt: {
    height: '100%',
    backgroundColor: '#0284C7',
  },
  dualBarCompletion: {
    height: '100%',
    backgroundColor: '#16A34A',
  },
  modelBarsWrap: {
    marginTop: 6,
    gap: 7,
  },
  modelBarItem: {
    gap: 3,
  },
  modelBarName: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  modelBarMeta: {
    fontSize: 11,
    color: '#64748B',
  },
  singleBarTrack: {
    height: 5,
    backgroundColor: '#F1F5F9',
    borderRadius: 3,
    overflow: 'hidden',
  },
  singleBarFill: {
    height: '100%',
    backgroundColor: '#22C55E',
    borderRadius: 3,
  },
  aiAdvisorCard: {
    backgroundColor: '#F0FDF4',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#86EFAC',
    gap: 10,
  },
  aiAdvisorSub: {
    fontSize: 12.5,
    color: '#166534',
    lineHeight: 18,
  },
  provTargetChip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#DCFCE7',
  },
  provTargetChipActive: {
    backgroundColor: '#15803D',
  },
  provTargetChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  aiInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  aiWishInput: {
    flex: 1,
    minHeight: 46,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: '#0F172A',
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  aiRecBtn: {
    backgroundColor: '#15803D',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  aiRecBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  recList: {
    gap: 9,
    marginTop: 2,
  },
  recItemCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 6,
  },
  recSlotBadge: {
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  recSlotBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0369A1',
  },
  recPriceText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#15803D',
  },
  recModelId: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0F172A',
  },
  recReason: {
    fontSize: 12.5,
    color: '#475569',
    lineHeight: 18,
  },
  adoptBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#0F172A',
    paddingVertical: 9,
    borderRadius: 9,
    marginTop: 2,
  },
  adoptBtnDone: {
    backgroundColor: '#DCFCE7',
  },
  adoptBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  slotBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  slotBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  routeBlock: {
    paddingTop: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    gap: 4,
  },
  routeTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  routeSub: {
    fontSize: 11.5,
    color: '#64748B',
    lineHeight: 16,
  },
  routePickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    marginTop: 2,
    gap: 8,
  },
  routePickerText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  searchSwitchTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  searchSwitchText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
  },
  sttModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    paddingTop: 4,
  },
  sttModeLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  modeChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  modeChipActive: {
    backgroundColor: '#0F172A',
  },
  modeChipText: {
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '600',
  },
  modeChipTextActive: {
    color: '#FFFFFF',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  sectionHeading: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  addProvBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  addProvText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  provTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  provNameInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#CBD5E1',
    paddingVertical: 3,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 14,
    color: '#0F172A',
  },
  keyInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  eyeBtn: {
    padding: 9,
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
  },
  provBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    backgroundColor: '#F1F5F9',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  goalGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  goalCell: {
    flex: 1,
    gap: 4,
  },
  primarySaveBtn: {
    backgroundColor: '#16A34A',
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  primarySaveText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
  backupDesc: {
    fontSize: 12.5,
    color: '#475569',
    lineHeight: 18,
  },
  backupExportBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0284C7',
    paddingVertical: 12,
    borderRadius: 12,
  },
  backupExportText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  backupImportBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#E2E8F0',
    paddingVertical: 12,
    borderRadius: 12,
  },
  backupImportText: {
    color: '#0F172A',
    fontSize: 13.5,
    fontWeight: '700',
  },
  // Picker Modal
  pickerModal: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  pickerTitle: {
    fontSize: 16.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  pickerSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  pickerCloseBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
  },
  pickerCloseText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  pickerProvBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  pickerProvTab: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
  },
  pickerProvTabActive: {
    backgroundColor: '#0F172A',
  },
  pickerProvTabText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  pickerSearchArea: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#FFFFFF',
  },
  pickerSearchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 9,
    gap: 6,
  },
  pickerSearchInput: {
    flex: 1,
    fontSize: 14.5,
    color: '#0F172A',
    paddingVertical: 0,
  },
  syncMiniBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  modFilterChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  modFilterChipActive: {
    backgroundColor: '#DCFCE7',
    borderColor: '#86EFAC',
  },
  modFilterText: {
    fontSize: 12,
    color: '#64748B',
  },
  useCustomIdBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F0FDF4',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: '#BBF7D0',
  },
  useCustomIdText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#15803D',
  },
  pickerListContent: {
    padding: 14,
    paddingBottom: 36,
    gap: 8,
  },
  pickerModelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 13,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  pickerModelRowSelected: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  pickerModelId: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  pickerModelSub: {
    fontSize: 11.5,
    color: '#64748B',
  },
  starBadge: {
    backgroundColor: '#FEF9C3',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  starBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#A16207',
  },
  capBadgeVision: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  capBadgeVisionText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#15803D',
  },
  capBadgeAudio: {
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  capBadgeAudioText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#0369A1',
  },
});
