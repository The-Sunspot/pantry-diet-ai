import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AIAdvisorModal } from './src/components/AIAdvisorModal';
import { AppProvider, useApp } from './src/context/AppContext';
import {
  applyBackupPayload,
  readAndValidateBackupFromUri,
} from './src/db/database';
import { BodyTrendScreen } from './src/screens/BodyTrendScreen';
import { DailyLogScreen } from './src/screens/DailyLogScreen';
import { KitchenScreen } from './src/screens/KitchenScreen';
import { MemoScreen } from './src/screens/MemoScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { parseIncomingHealthSyncUrl } from './src/utils/appleHealthBridge';
import { estimateBodyComposition } from './src/utils/bodyMetrics';

function isIncomingLocalFileUrl(url: string | null): url is string {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (lower.startsWith('file://') || lower.startsWith('content://')) {
    return true;
  }
  return false;
}

function MainShell() {
  const {
    ready,
    activeTab,
    setActiveTab,
    dayMemos,
    bodyProfile,
    openAdvisor,
    addWeightRecordAction,
    refreshAll,
  } = useApp();
  const incomingUrl = Linking.useLinkingURL();
  const handledUrlRef = useRef<string | null>(null);

  const unconvertedCount = useMemo(
    () => dayMemos.filter((m) => !m.isConverted).length,
    [dayMemos]
  );

  // 监听外部传入的 .json 备份文件，以及来自 iOS「快捷指令 ↔ 苹果健康」的体重同步回调
  useEffect(() => {
    if (!ready || !incomingUrl) return;
    if (handledUrlRef.current === incomingUrl) return;

    const lower = incomingUrl.toLowerCase();

    // 1) 写入苹果健康成功回跳
    if (lower.startsWith('pantrydietai://health-saved')) {
      handledUrlRef.current = incomingUrl;
      Linking.clearInitialURL();
      Alert.alert(
        '已同步至苹果健康',
        '最新体重与体脂指标已通过快捷指令写入 iOS 系统健康。'
      );
      return;
    }

    // 2) 从苹果健康 / 华为运动健康读取并同步体重回本 App
    const healthSync = parseIncomingHealthSyncUrl(incomingUrl);
    if (healthSync) {
      handledUrlRef.current = incomingUrl;
      Linking.clearInitialURL();
      (async () => {
        const est = estimateBodyComposition({
          weightKg: healthSync.weightKg,
          profile: bodyProfile,
          explicitBodyFatPct: healthSync.bodyFatPct,
        });
        await addWeightRecordAction({
          date: healthSync.date,
          weightKg: est.weightKg,
          bodyFatPct: est.bodyFatPct,
          bmi: est.bmi,
          fatFreeMassKg: est.fatFreeMassKg,
          skeletalMuscleKg: est.skeletalMuscleKg,
          waterPct: est.waterPct,
          impedanceOhm: null,
          bmrKcal: est.bmrKcal,
          source: 'apple_health',
          note: '快捷指令从苹果健康同步',
        });
        setActiveTab('body');
        Alert.alert(
          '已同步健康体重',
          `已记录 ${healthSync.date} 体重 ${est.weightKg}kg${est.bodyFatPct ? `（体脂 ${est.bodyFatPct}%）` : ''}，每日动态热量与碳水目标已自动更新。`
        );
      })();
      return;
    }

    // 3) 外部应用（微信 / 文件）「用其他应用打开」.json 备份文件
    if (!isIncomingLocalFileUrl(incomingUrl)) return;
    handledUrlRef.current = incomingUrl;

    (async () => {
      try {
        const parsed = await readAndValidateBackupFromUri(incomingUrl);
        Linking.clearInitialURL();
        const uniqueDays = new Set(parsed.dishGroups.map((g) => g.date)).size;
        const keyCount = parsed.encryptedApiKeys
          ? Object.keys(parsed.encryptedApiKeys).length
          : 0;
        const memoCount = Array.isArray(parsed.memos) ? parsed.memos.length : 0;
        const weightCount = Array.isArray(parsed.weightLogs)
          ? parsed.weightLogs.length
          : 0;

        Alert.alert(
          '检测到私厨食记 JSON 备份',
          `包含 ${parsed.ingredients.length} 项厨房食材、${uniqueDays} 天饮食记录${weightCount > 0 ? `、${weightCount} 条体重记录` : ''}${memoCount > 0 ? `、${memoCount} 条备忘` : ''}${keyCount > 0 ? ` 及 ${keyCount} 个加密 API Key 与模型配置` : ''}。\n\n是否立即导入并合并到本机？`,
          [
            { text: '暂不导入', style: 'cancel' },
            {
              text: '立即导入',
              onPress: async () => {
                try {
                  const res = await applyBackupPayload(parsed);
                  await refreshAll();
                  Alert.alert(
                    '导入成功',
                    `已恢复 ${res.ingredientsCount} 项食材、${res.daysCount} 天饮食记录${res.memosCount > 0 ? `、${res.memosCount} 条备忘` : ''}${res.keysRestoredCount > 0 ? `，并自动还原 ${res.keysRestoredCount} 个 API Key` : ''}`
                  );
                } catch (err: any) {
                  Alert.alert(
                    '导入失败',
                    err?.message || '写入本地数据库时出错'
                  );
                }
              },
            },
          ]
        );
      } catch (err: any) {
        Linking.clearInitialURL();
        Alert.alert(
          '无法导入该 JSON 文件',
          err?.message || '请确认打开的是私厨食记导出的备份文件'
        );
      }
    })();
  }, [
    addWeightRecordAction,
    bodyProfile,
    incomingUrl,
    ready,
    refreshAll,
  ]);

  if (!ready) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color="#16A34A" />
        <Text style={styles.loadingText}>正在加载私厨食材库...</Text>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <StatusBar style="dark" />
      <View style={styles.body}>
        {activeTab === 'daily' && <DailyLogScreen />}
        {activeTab === 'memo' && (
          <MemoScreen onNavigateToDaily={() => setActiveTab('daily')} />
        )}
        {activeTab === 'body' && <BodyTrendScreen />}
        {activeTab === 'kitchen' && <KitchenScreen />}
        {activeTab === 'settings' && <SettingsScreen />}

        {/* 在非首页的其他页面提供轻量悬浮 AI 聊天入口，随时呼出统一管家操控全软件 */}
        {activeTab !== 'daily' && (
          <Pressable
            style={styles.globalAiFab}
            onPress={() => openAdvisor({ type: 'general' })}
          >
            <Ionicons name="chatbubbles" size={17} color="#FFFFFF" />
            <Text style={styles.globalAiFabText}>AI</Text>
          </Pressable>
        )}
      </View>

      {/* 底部主导航栏 */}
      <SafeAreaView edges={['bottom']} style={styles.tabBarSafe}>
        <View style={styles.tabBar}>
          <TabItem
            icon={activeTab === 'daily' ? 'calendar' : 'calendar-outline'}
            label="饮食日历"
            active={activeTab === 'daily'}
            onPress={() => setActiveTab('daily')}
          />
          <TabItem
            icon={
              activeTab === 'memo' ? 'document-text' : 'document-text-outline'
            }
            label="随手备忘"
            badgeCount={unconvertedCount}
            active={activeTab === 'memo'}
            onPress={() => setActiveTab('memo')}
          />
          <TabItem
            icon={activeTab === 'body' ? 'fitness' : 'fitness-outline'}
            label="身体趋势"
            active={activeTab === 'body'}
            onPress={() => setActiveTab('body')}
          />
          <TabItem
            icon={activeTab === 'kitchen' ? 'nutrition' : 'nutrition-outline'}
            label="我的厨房"
            active={activeTab === 'kitchen'}
            onPress={() => setActiveTab('kitchen')}
          />
          <TabItem
            icon={activeTab === 'settings' ? 'options' : 'options-outline'}
            label="AI 与设置"
            active={activeTab === 'settings'}
            onPress={() => setActiveTab('settings')}
          />
        </View>
      </SafeAreaView>

      {/* 全局上下文感知 AI 营养与食谱顾问弹窗 */}
      <AIAdvisorModal />
    </SafeAreaView>
  );
}

function TabItem({
  icon,
  label,
  badgeCount = 0,
  active,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  badgeCount?: number;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.tabItem} onPress={onPress}>
      <View style={styles.iconWrap}>
        <Ionicons
          name={icon}
          size={21}
          color={active ? '#16A34A' : '#94A3B8'}
        />
        {badgeCount > 0 && (
          <View style={styles.tabBadge}>
            <Text style={styles.tabBadgeText}>
              {badgeCount > 9 ? '9+' : badgeCount}
            </Text>
          </View>
        )}
      </View>
      <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
        {label}
      </Text>
    </Pressable>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <MainShell />
      </AppProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  body: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    position: 'relative',
  },
  globalAiFab: {
    position: 'absolute',
    right: 16,
    bottom: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0F172A',
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 22,
    shadowColor: '#0F172A',
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  globalAiFabText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
    gap: 10,
  },
  loadingText: {
    fontSize: 14,
    color: '#64748B',
  },
  tabBarSafe: {
    backgroundColor: '#FFFFFF',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
  },
  tabBar: {
    flexDirection: 'row',
    height: 54,
    backgroundColor: '#FFFFFF',
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  iconWrap: {
    position: 'relative',
  },
  tabBadge: {
    position: 'absolute',
    top: -4,
    right: -10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#16A34A',
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#94A3B8',
  },
  tabLabelActive: {
    color: '#16A34A',
    fontWeight: '700',
  },
});
