import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AIAdvisorModal } from './src/components/AIAdvisorModal';
import { AppProvider, useApp } from './src/context/AppContext';
import { DailyLogScreen } from './src/screens/DailyLogScreen';
import { KitchenScreen } from './src/screens/KitchenScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';

type RootTab = 'daily' | 'kitchen' | 'settings';

function MainShell() {
  const { ready } = useApp();
  const [activeTab, setActiveTab] = useState<RootTab>('daily');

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
        {activeTab === 'kitchen' && <KitchenScreen />}
        {activeTab === 'settings' && <SettingsScreen />}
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
  active,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.tabItem} onPress={onPress}>
      <Ionicons
        name={icon}
        size={22}
        color={active ? '#16A34A' : '#94A3B8'}
      />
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
  tabLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#94A3B8',
  },
  tabLabelActive: {
    color: '#16A34A',
    fontWeight: '700',
  },
});
