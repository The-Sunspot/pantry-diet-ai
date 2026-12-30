import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useAnimatedValue,
  View,
} from 'react-native';
import { AddMealModal } from '../components/AddMealModal';
import {
  DishEditorModal,
  DishEditorTarget,
} from '../components/DishEditorModal';
import { useApp } from '../context/AppContext';
import {
  DishGroup,
  MEAL_LABELS,
  MEAL_ORDER,
  MealType,
} from '../types/models';
import {
  buildDayMarkdown,
  buildDishMarkdown,
  buildMealMarkdown,
  formatDateKey,
  formatFriendlyDate,
  getMonthGrid,
  getWeekDatesAround,
  inferDefaultMealTypeByHour,
  parseDateKey,
  sumDishGroups,
  sumMealItems,
} from '../utils/nutrition';

export function DailyLogScreen() {
  const {
    selectedDate,
    setSelectedDate,
    dayGroups,
    dayMemos,
    monthCalories,
    goals,
    bodyProfile,
    weightLogs,
    selectedDayTrainingMode,
    openAdvisor,
    refreshMonthMap,
    restoreDaySnapshotAction,
    removeDishGroupAction,
    saveRecipeAction,
    markMemosConvertedAction,
    setDayTrainingModeAction,
  } = useApp();

  const [showMonthCalendar, setShowMonthCalendar] = useState(false);
  const [calendarCursor, setCalendarCursor] = useState(() =>
    parseDateKey(selectedDate)
  );

  const [mealModalVisible, setMealModalVisible] = useState(false);
  const [mealModalTab, setMealModalTab] = useState<
    'voice_ai' | 'pantry_pick' | 'recipes'
  >('voice_ai');
  const [mealModalType, setMealModalType] = useState<MealType | undefined>(
    undefined
  );
  const [mealModalModifyMode, setMealModalModifyMode] = useState(false);
  const [mealModalPrefill, setMealModalPrefill] = useState<string | undefined>(
    undefined
  );
  const [mealModalAutoRun, setMealModalAutoRun] = useState(false);
  const [compilingMemoIds, setCompilingMemoIds] = useState<string[]>([]);

  const unconvertedMemos = useMemo(
    () => dayMemos.filter((m) => !m.isConverted),
    [dayMemos]
  );

  // Full Dish Editor (手动增删改配料 + AI 语音修改)
  const [editorTarget, setEditorTarget] = useState<DishEditorTarget>(null);

  // 语音改餐后的顶部 3 秒可撤销横幅
  const [undoSnapshot, setUndoSnapshot] = useState<{
    date: string;
    groups: DishGroup[];
    summary: string;
  } | null>(null);
  const undoAnim = useAnimatedValue(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const showMutationUndoBanner = (snapshot: DishGroup[], summary: string) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoSnapshot({ date: selectedDate, groups: snapshot, summary });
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
      }).start(() => setUndoSnapshot(null));
    }, 3200);
  };

  const weekDates = useMemo(() => getWeekDatesAround(selectedDate), [selectedDate]);
  const dayTotal = useMemo(() => sumDishGroups(dayGroups), [dayGroups]);

  const shiftDay = (delta: number) => {
    const d = parseDateKey(selectedDate);
    d.setDate(d.getDate() + delta);
    setSelectedDate(formatDateKey(d));
  };

  const openMonthModal = () => {
    const d = parseDateKey(selectedDate);
    setCalendarCursor(d);
    refreshMonthMap(d.getFullYear(), d.getMonth());
    setShowMonthCalendar(true);
  };

  const shiftCalendarMonth = (delta: number) => {
    const next = new Date(
      calendarCursor.getFullYear(),
      calendarCursor.getMonth() + delta,
      1
    );
    setCalendarCursor(next);
    refreshMonthMap(next.getFullYear(), next.getMonth());
  };

  const openAddMeal = (
    tab: 'voice_ai' | 'pantry_pick' | 'recipes',
    mt?: MealType,
    isModify = false
  ) => {
    setMealModalTab(tab);
    setMealModalType(
      mt !== undefined
        ? mt
        : tab === 'pantry_pick'
          ? inferDefaultMealTypeByHour()
          : undefined
    );
    setMealModalModifyMode(isModify);
    setMealModalPrefill(undefined);
    setMealModalAutoRun(false);
    setCompilingMemoIds([]);
    setMealModalVisible(true);
  };

  const openCompileMemosInDaily = () => {
    if (unconvertedMemos.length === 0) return;
    const lines = unconvertedMemos
      .map((m) => `[${m.timeLabel} 记录] ${m.content}`)
      .join('\n');
    setMealModalTab('voice_ai');
    setMealModalType(undefined);
    setMealModalModifyMode(false);
    setMealModalPrefill(
      `以下是我今天随手记下的饮食备忘，请自动按早/午/晚/加餐归类并匹配厨房食材：\n${lines}`
    );
    setMealModalAutoRun(true);
    setCompilingMemoIds(unconvertedMemos.map((m) => m.id));
    setMealModalVisible(true);
  };

  const handleOpenGeneralChat = () => {
    openAdvisor({
      type: 'general',
    });
  };

  const handleQuickPeriodReview = (period: 'day' | 'week' | 'month') => {
    if (period === 'day') {
      openAdvisor({
        type: 'day',
        date: selectedDate,
        title: `复盘 ${selectedDate} 饮食`,
        initialPrompt: `请帮我复盘 ${selectedDate}（${formatFriendlyDate(selectedDate)}）全天的饮食热量、蛋白质/碳水/脂肪比例与钠摄入量，看看有哪些菜可以优化，并给下一顿提建议。`,
        autoSendInitialPrompt: true,
        startNewSession: true,
        contextMarkdown: buildDayMarkdown(selectedDate, dayGroups, goals),
      });
    } else if (period === 'week') {
      openAdvisor({
        type: 'week',
        date: selectedDate,
        title: '复盘本周饮食与趋势',
        initialPrompt:
          '请查询我最近 7 天的饮食记录与体重体脂数据，全面复盘本周的日均热量缺口、蛋白质达标情况、钠波动以及减脂趋势。',
        autoSendInitialPrompt: true,
        startNewSession: true,
      });
    } else {
      openAdvisor({
        type: 'month',
        date: selectedDate,
        title: '复盘本月减脂进度',
        initialPrompt:
          '请查询我最近 30 天的饮食与体重趋势数据，做一次本月减脂复盘，分析真实代谢表现并给出接下来的饮食与运动策略。',
        autoSendInitialPrompt: true,
        startNewSession: true,
      });
    }
  };

  const handleAskMealAdvisor = (mt: MealType) => {
    openAdvisor({
      type: 'meal',
      date: selectedDate,
      mealType: mt,
      title: `${selectedDate} ${MEAL_LABELS[mt]}点评`,
      initialPrompt: `请帮我点评一下 ${selectedDate} 的${MEAL_LABELS[mt]}：蛋白质、碳水、脂肪和钠均衡吗？菜谱油盐酱料有没有优化空间？`,
      autoSendInitialPrompt: true,
      startNewSession: true,
      contextMarkdown: buildMealMarkdown(selectedDate, mt, dayGroups),
    });
  };

  const handleAskDishAdvisor = (group: DishGroup) => {
    openAdvisor({
      type: 'dish',
      date: selectedDate,
      mealType: group.mealType,
      dishGroupId: group.id,
      title: `点评 ${group.name}`,
      initialPrompt: `请点评一下这道「${group.name}」的营养与调料配比，和经典减脂做法相比有什么可以优化的地方？`,
      autoSendInitialPrompt: true,
      startNewSession: true,
      contextMarkdown: buildDishMarkdown(group),
    });
  };

  const handleSaveGroupAsRecipe = async (group: DishGroup) => {
    await saveRecipeAction({
      name: group.name,
      note: `保存自 ${group.date} ${MEAL_LABELS[group.mealType]}`,
      items: group.items.map((it) => ({
        ingredientId: it.ingredientId,
        ingredientName: it.ingredientName,
        grams: it.grams,
        unitLabel: it.unitLabel,
        caloriesPer100: it.caloriesPer100,
        proteinPer100: it.proteinPer100,
        fatPer100: it.fatPer100,
        carbsPer100: it.carbsPer100,
        sodiumPer100: it.sodiumPer100,
      })),
    });
    Alert.alert('已存入常用菜谱', `下次记餐时可直接选用「${group.name}」`);
  };

  const confirmDeleteGroup = (group: DishGroup) => {
    Alert.alert('删除记录', `确定删除「${group.name}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => removeDishGroupAction(group.id),
      },
    ]);
  };

  const calDiff = goals.dailyCalories - dayTotal.calories;
  const calPct = Math.min(100, Math.round((dayTotal.calories / Math.max(1, goals.dailyCalories)) * 100));

  const monthCells = useMemo(
    () => getMonthGrid(calendarCursor.getFullYear(), calendarCursor.getMonth()),
    [calendarCursor]
  );

  return (
    <View style={styles.screen}>
      {undoSnapshot && (
        <Animated.View
          style={[
            styles.undoBannerWrap,
            {
              opacity: undoAnim,
              transform: [
                {
                  translateY: undoAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-28, 0],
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
              const snap = undoSnapshot;
              setUndoSnapshot(null);
              await restoreDaySnapshotAction(snap.date, snap.groups);
            }}
          >
            <Text style={styles.undoBannerText} numberOfLines={1}>
              {undoSnapshot.summary}
            </Text>
            <View style={styles.undoPill}>
              <Ionicons name="arrow-undo" size={13} color="#0F172A" />
              <Text style={styles.undoPillText}>撤销</Text>
            </View>
          </Pressable>
        </Animated.View>
      )}

      {/* 顶部日期切换与周日历条 */}
      <View style={styles.topCalendarCard}>
        <View style={styles.dateNavRow}>
          <Pressable onPress={() => shiftDay(-1)} style={styles.navArrow}>
            <Ionicons name="chevron-back" size={20} color="#334155" />
          </Pressable>
          <Pressable style={styles.dateTitleBtn} onPress={openMonthModal}>
            <Ionicons name="calendar-outline" size={17} color="#16A34A" />
            <Text style={styles.dateTitleText}>
              {formatFriendlyDate(selectedDate)}
            </Text>
            <Ionicons name="chevron-down" size={15} color="#64748B" />
          </Pressable>
          <Pressable onPress={() => shiftDay(1)} style={styles.navArrow}>
            <Ionicons name="chevron-forward" size={20} color="#334155" />
          </Pressable>
        </View>

        <View style={styles.weekRow}>
          {weekDates.map((wd) => {
            const active = wd.dateStr === selectedDate;
            const hasCal = (monthCalories[wd.dateStr] || 0) > 0;
            return (
              <Pressable
                key={wd.dateStr}
                onPress={() => setSelectedDate(wd.dateStr)}
                style={[styles.weekCell, active && styles.weekCellActive]}
              >
                <Text
                  style={[
                    styles.weekLabel,
                    active && styles.weekTextActive,
                  ]}
                >
                  {wd.weekdayShort}
                </Text>
                <Text
                  style={[
                    styles.weekDayNum,
                    wd.isToday && !active && { color: '#16A34A' },
                    active && styles.weekTextActive,
                  ]}
                >
                  {wd.dayNum}
                </Text>
                <View
                  style={[
                    styles.calDot,
                    hasCal
                      ? active
                        ? { backgroundColor: '#FFFFFF' }
                        : { backgroundColor: '#16A34A' }
                      : { backgroundColor: 'transparent' },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
      >
        {/* 热量、三大营养素与钠含量总览看板 */}
        <View style={styles.summaryCard}>
          <View style={styles.summaryTopRow}>
            <View>
              <Text style={styles.summaryLabel}>当日总摄入热量</Text>
              <View style={styles.kcalHeroRow}>
                <Text style={styles.kcalBig}>{dayTotal.calories}</Text>
                <Text style={styles.kcalUnit}>
                  / {goals.dailyCalories} kcal
                </Text>
              </View>
              <Text
                style={[
                  styles.remainText,
                  calDiff < 0 && { color: '#DC2626' },
                ]}
              >
                {calDiff >= 0
                  ? `还可摄入 ${calDiff} kcal`
                  : `已超出目标 ${Math.abs(calDiff)} kcal`}
              </Text>
            </View>

            <Pressable
              style={styles.aiDayBtn}
              onPress={handleOpenGeneralChat}
            >
              <Ionicons name="chatbubbles" size={15} color="#FFFFFF" />
              <Text style={styles.aiDayBtnText}>AI 聊天管家</Text>
            </Pressable>
          </View>

          {/* 一键周期复盘快捷胶囊条 */}
          <View style={styles.quickReviewRow}>
            <Pressable
              style={styles.quickReviewChip}
              onPress={() => handleQuickPeriodReview('day')}
            >
              <Ionicons name="sparkles" size={12} color="#15803D" />
              <Text style={styles.quickReviewChipText}>复盘今日</Text>
            </Pressable>
            <Pressable
              style={styles.quickReviewChip}
              onPress={() => handleQuickPeriodReview('week')}
            >
              <Ionicons name="calendar-outline" size={12} color="#15803D" />
              <Text style={styles.quickReviewChipText}>复盘本周</Text>
            </Pressable>
            <Pressable
              style={styles.quickReviewChip}
              onPress={() => handleQuickPeriodReview('month')}
            >
              <Ionicons name="stats-chart-outline" size={12} color="#15803D" />
              <Text style={styles.quickReviewChipText}>复盘本月</Text>
            </Pressable>
          </View>

          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${calPct}%`,
                  backgroundColor: calDiff < 0 ? '#EF4444' : '#16A34A',
                },
              ]}
            />
          </View>

          {/* 休息日 / 运动日 快捷档位与最新体脂秤联动状态条 */}
          <View style={styles.dynamicStatusStrip}>
            <View style={styles.dayModeMiniSwitch}>
              <Pressable
                style={[
                  styles.dayModeMiniBtn,
                  selectedDayTrainingMode === 'rest' &&
                    styles.dayModeMiniBtnRest,
                ]}
                onPress={() => setDayTrainingModeAction(selectedDate, 'rest')}
              >
                <Text
                  style={[
                    styles.dayModeMiniText,
                    selectedDayTrainingMode === 'rest' && {
                      color: '#0F172A',
                      fontWeight: '800',
                    },
                  ]}
                >
                  休息日
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.dayModeMiniBtn,
                  selectedDayTrainingMode === 'workout' &&
                    styles.dayModeMiniBtnWorkout,
                ]}
                onPress={() =>
                  setDayTrainingModeAction(selectedDate, 'workout')
                }
              >
                <Text
                  style={[
                    styles.dayModeMiniText,
                    selectedDayTrainingMode === 'workout' && {
                      color: '#FFFFFF',
                      fontWeight: '800',
                    },
                  ]}
                >
                  🔥 运动日 (+{bodyProfile.workoutExtraKcal})
                </Text>
              </Pressable>
            </View>

            <Text style={styles.dynamicWeightHint} numberOfLines={1}>
              {weightLogs[0]
                ? `秤重 ${weightLogs[0].weightKg}kg${weightLogs[0].bodyFatPct ? ` · 脂 ${weightLogs[0].bodyFatPct}%` : ''}`
                : bodyProfile.autoSyncGoals
                  ? '科学动态目标已启用'
                  : '固定手动目标'}
            </Text>
          </View>

          {/* 蛋白质 / 脂肪 / 碳水 / 钠 四宫格 */}
          <View style={styles.macroGrid}>
            <MacroMetricBox
              label="蛋白质"
              current={dayTotal.protein}
              target={goals.dailyProtein}
              unit="g"
              color="#0284C7"
            />
            <MacroMetricBox
              label="碳水"
              current={dayTotal.carbs}
              target={goals.dailyCarbs}
              unit="g"
              color="#16A34A"
            />
            <MacroMetricBox
              label="脂肪"
              current={dayTotal.fat}
              target={goals.dailyFat}
              unit="g"
              color="#D97706"
            />
            <MacroMetricBox
              label="钠摄入"
              current={dayTotal.sodium}
              target={goals.dailySodium}
              unit="mg"
              color={dayTotal.sodium > goals.dailySodium ? '#DC2626' : '#7C3AED'}
            />
          </View>
        </View>

        {/* 当日若有尚未整理的随手备忘，提供一键 AI 汇总记餐快捷条 */}
        {unconvertedMemos.length > 0 && (
          <Pressable
            style={styles.memoCompileBanner}
            onPress={openCompileMemosInDaily}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.memoCompileTitle}>
                今日有 {unconvertedMemos.length} 条随手备忘待整理
              </Text>
              <Text style={styles.memoCompilePreview} numberOfLines={1}>
                最新：{unconvertedMemos[unconvertedMemos.length - 1].content}
              </Text>
            </View>
            <View style={styles.memoCompileActionPill}>
              <Ionicons name="sparkles" size={13} color="#FFFFFF" />
              <Text style={styles.memoCompileActionText}>一键汇总记餐</Text>
            </View>
          </Pressable>
        )}

        {/* 按早 / 午 / 晚 / 加餐展示记录 */}
        {MEAL_ORDER.map((mt) => {
          const groups = dayGroups.filter((g) => g.mealType === mt);
          const mealSum = sumDishGroups(groups);

          return (
            <View key={mt} style={styles.mealSection}>
              <View style={styles.mealHeaderBlock}>
                <View style={styles.mealHeader}>
                  <View style={styles.mealHeaderLeft}>
                    <Text style={styles.mealTitle}>{MEAL_LABELS[mt]}</Text>
                    {groups.length > 0 && (
                      <Text style={styles.mealSubtotal} numberOfLines={1}>
                        {mealSum.calories} kcal · 钠 {mealSum.sodium}mg
                      </Text>
                    )}
                  </View>

                  <Pressable
                    style={styles.addMealMiniBtn}
                    onPress={() => openAddMeal('voice_ai', mt, false)}
                  >
                    <Ionicons name="add" size={17} color="#15803D" />
                    <Text style={styles.addMealMiniText}>记录</Text>
                  </Pressable>
                </View>

                {groups.length > 0 && (
                  <View style={styles.mealSubActionsRow}>
                    <Pressable
                      style={styles.voiceModifyChip}
                      onPress={() => openAddMeal('voice_ai', mt, true)}
                    >
                      <Ionicons name="mic-outline" size={13} color="#15803D" />
                      <Text style={styles.voiceModifyChipText}>语音改这顿</Text>
                    </Pressable>
                    <Pressable
                      style={styles.askMealChip}
                      onPress={() => handleAskMealAdvisor(mt)}
                    >
                      <Ionicons
                        name="sparkles-outline"
                        size={13}
                        color="#0369A1"
                      />
                      <Text style={styles.askMealChipText}>AI 问这顿</Text>
                    </Pressable>
                  </View>
                )}
              </View>

              {groups.length === 0 ? (
                <Pressable
                  style={styles.emptyMealHint}
                  onPress={() => openAddMeal('voice_ai', mt)}
                >
                  <Text style={styles.emptyMealText}>
                    点击语音或从厨房点选记录{MEAL_LABELS[mt]}
                  </Text>
                </Pressable>
              ) : (
                <View style={styles.groupList}>
                  {groups.map((grp) => {
                    const grpSum = sumMealItems(grp.items);
                    const isMultiDish = !grp.isSingleItem || grp.items.length > 1;

                    return (
                      <View key={grp.id} style={styles.dishCard}>
                        <View style={styles.dishTopRow}>
                          <View style={{ flex: 1 }}>
                            <View style={styles.dishTitleRow}>
                              <Text style={styles.dishName}>{grp.name}</Text>
                              {isMultiDish && (
                                <View style={styles.dishBadge}>
                                  <Text style={styles.dishBadgeText}>自制菜品</Text>
                                </View>
                              )}
                            </View>
                            <Text style={styles.dishMacroSummary}>
                              {grpSum.calories} kcal · P {grpSum.protein}g · F{' '}
                              {grpSum.fat}g · C {grpSum.carbs}g · 钠{' '}
                              {grpSum.sodium}mg
                            </Text>
                          </View>

                          <View style={styles.dishActionIcons}>
                            <Pressable
                              style={styles.editDishBtn}
                              onPress={() =>
                                setEditorTarget({
                                  mode: 'logged_dish',
                                  group: grp,
                                })
                              }
                            >
                              <Ionicons
                                name="create-outline"
                                size={14}
                                color="#0F172A"
                              />
                              <Text style={styles.editDishBtnText}>编辑/加料</Text>
                            </Pressable>
                            <Pressable
                              style={styles.aiDishBtn}
                              onPress={() => handleAskDishAdvisor(grp)}
                            >
                              <Ionicons
                                name="chatbubble-ellipses-outline"
                                size={14}
                                color="#15803D"
                              />
                              <Text style={styles.aiDishBtnText}>点评</Text>
                            </Pressable>
                            {isMultiDish && (
                              <Pressable
                                onPress={() => handleSaveGroupAsRecipe(grp)}
                                hitSlop={8}
                                style={styles.iconHit}
                              >
                                <Ionicons
                                  name="bookmark-outline"
                                  size={17}
                                  color="#64748B"
                                />
                              </Pressable>
                            )}
                            <Pressable
                              onPress={() => confirmDeleteGroup(grp)}
                              hitSlop={8}
                              style={styles.iconHit}
                            >
                              <Ionicons
                                name="trash-outline"
                                size={17}
                                color="#94A3B8"
                              />
                            </Pressable>
                          </View>
                        </View>

                        {/* 食材与调料克数明细（点击打开完整手动+AI语音菜品编辑器，可补加蚝油/改克数/删项） */}
                        <View style={styles.itemsContainer}>
                          {grp.items.map((it) => (
                            <Pressable
                              key={it.id}
                              style={styles.itemLine}
                              onPress={() =>
                                setEditorTarget({
                                  mode: 'logged_dish',
                                  group: grp,
                                })
                              }
                            >
                              <Text style={styles.itemLineName}>
                                {it.ingredientName}
                              </Text>
                              <View style={styles.itemLineRight}>
                                <Text style={styles.itemLineGrams}>
                                  {it.grams}
                                  {it.unitLabel}
                                </Text>
                                <Text style={styles.itemLineKcal}>
                                  {it.calories} kcal
                                </Text>
                                <Ionicons
                                  name="create-outline"
                                  size={14}
                                  color="#94A3B8"
                                />
                              </View>
                            </Pressable>
                          ))}
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>

      {/* 底部极速记餐双悬浮栏 */}
      <View style={styles.floatingDock}>
        <Pressable
          style={styles.dockVoiceBtn}
          onPress={() => openAddMeal('voice_ai')}
        >
          <Ionicons name="sparkles" size={19} color="#FFFFFF" />
          <Text style={styles.dockVoiceText}>语音 / 截图随心记</Text>
        </Pressable>
        <Pressable
          style={styles.dockPickBtn}
          onPress={() => openAddMeal('pantry_pick')}
        >
          <Ionicons name="flash" size={18} color="#FFFFFF" />
          <Text style={styles.dockPickText}>厨房点选</Text>
        </Pressable>
      </View>

      {/* 记餐与语音改餐弹窗 */}
      <AddMealModal
        visible={mealModalVisible}
        initialTab={mealModalTab}
        initialMealType={mealModalType}
        initialModifyMode={mealModalModifyMode}
        initialPrefillText={mealModalPrefill}
        autoRunOnOpen={mealModalAutoRun}
        onConfirmedSuccess={async () => {
          if (compilingMemoIds.length > 0) {
            await markMemosConvertedAction(compilingMemoIds, true);
            setCompilingMemoIds([]);
          }
        }}
        onAppliedMutations={showMutationUndoBanner}
        onClose={() => setMealModalVisible(false)}
      />

      {/* 完整菜品配料手动增删改 + AI 语音编辑器 */}
      <DishEditorModal
        target={editorTarget}
        onClose={() => setEditorTarget(null)}
      />

      {/* 月历选择弹窗 */}
      <Modal
        visible={showMonthCalendar}
        transparent
        animationType="fade"
        onRequestClose={() => setShowMonthCalendar(false)}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => setShowMonthCalendar(false)}
        >
          <Pressable style={styles.calendarDialog} onPress={() => {}}>
            <View style={styles.calHeader}>
              <Pressable onPress={() => shiftCalendarMonth(-1)} hitSlop={10}>
                <Ionicons name="chevron-back" size={22} color="#0F172A" />
              </Pressable>
              <Text style={styles.calHeaderTitle}>
                {calendarCursor.getFullYear()}年{calendarCursor.getMonth() + 1}月
              </Text>
              <Pressable onPress={() => shiftCalendarMonth(1)} hitSlop={10}>
                <Ionicons name="chevron-forward" size={22} color="#0F172A" />
              </Pressable>
            </View>

            <View style={styles.calWeekHeader}>
              {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                <Text key={w} style={styles.calWeekHeaderText}>
                  {w}
                </Text>
              ))}
            </View>

            <View style={styles.calGrid}>
              {monthCells.map((ds, idx) => {
                if (!ds) {
                  return <View key={`blank_${idx}`} style={styles.calCell} />;
                }
                const dayNum = Number(ds.slice(-2));
                const kcal = monthCalories[ds] || 0;
                const isSelected = ds === selectedDate;
                return (
                  <Pressable
                    key={ds}
                    style={[
                      styles.calCell,
                      isSelected && styles.calCellSelected,
                    ]}
                    onPress={() => {
                      setSelectedDate(ds);
                      setShowMonthCalendar(false);
                    }}
                  >
                    <Text
                      style={[
                        styles.calCellDay,
                        isSelected && { color: '#FFFFFF', fontWeight: '700' },
                      ]}
                    >
                      {dayNum}
                    </Text>
                    {kcal > 0 && (
                      <Text
                        style={[
                          styles.calCellKcal,
                          isSelected && { color: '#DCFCE7' },
                        ]}
                        numberOfLines={1}
                      >
                        {kcal}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              style={styles.backTodayBtn}
              onPress={() => {
                setSelectedDate(formatDateKey(new Date()));
                setShowMonthCalendar(false);
              }}
            >
              <Text style={styles.backTodayText}>回到今天</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function MacroMetricBox({
  label,
  current,
  target,
  unit,
  color,
}: {
  label: string;
  current: number;
  target: number;
  unit: string;
  color: string;
}) {
  const pct = Math.min(100, Math.round((current / Math.max(1, target)) * 100));
  return (
    <View style={styles.metricBox}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>
        {current}
        <Text style={styles.metricTarget}>
          /{target}
          {unit}
        </Text>
      </Text>
      <View style={styles.miniTrack}>
        <View
          style={[
            styles.miniFill,
            { width: `${pct}%`, backgroundColor: color },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  undoBannerWrap: {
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
    shadowColor: '#0F172A',
    shadowOpacity: 0.24,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  undoBannerText: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
    marginRight: 8,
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
  voiceModifyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 10,
  },
  voiceModifyChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  editDishBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  editDishBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  topCalendarCard: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  dateNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  navArrow: {
    padding: 6,
  },
  dateTitleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  dateTitleText: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  weekRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  weekCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    borderRadius: 12,
    marginHorizontal: 2,
  },
  weekCellActive: {
    backgroundColor: '#16A34A',
  },
  weekLabel: {
    fontSize: 11.5,
    color: '#64748B',
  },
  weekDayNum: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    marginTop: 2,
  },
  weekTextActive: {
    color: '#FFFFFF',
  },
  calDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    marginTop: 3,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 96,
    gap: 14,
  },
  summaryCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  memoCompileBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: '#F0FDF4',
    borderRadius: 15,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  memoCompileTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#14532D',
  },
  memoCompilePreview: {
    fontSize: 12,
    color: '#15803D',
  },
  memoCompileActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#16A34A',
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
  },
  memoCompileActionText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  summaryTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  summaryLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  kcalHeroRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginTop: 2,
  },
  kcalBig: {
    fontSize: 32,
    fontWeight: '800',
    color: '#0F172A',
  },
  kcalUnit: {
    fontSize: 14,
    color: '#64748B',
    fontWeight: '600',
  },
  remainText: {
    fontSize: 12.5,
    color: '#16A34A',
    fontWeight: '600',
    marginTop: 2,
  },
  aiDayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0F172A',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  aiDayBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  quickReviewRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  quickReviewChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  quickReviewChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  progressTrack: {
    height: 8,
    backgroundColor: '#F1F5F9',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  dynamicStatusStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dayModeMiniSwitch: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 9,
    padding: 2,
  },
  dayModeMiniBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
  },
  dayModeMiniBtnRest: {
    backgroundColor: '#FFFFFF',
  },
  dayModeMiniBtnWorkout: {
    backgroundColor: '#EA580C',
  },
  dayModeMiniText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#64748B',
  },
  dynamicWeightHint: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
  },
  macroGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  metricBox: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 8,
    gap: 4,
  },
  metricLabel: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  metricValue: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  metricTarget: {
    fontSize: 10.5,
    fontWeight: '500',
    color: '#94A3B8',
  },
  miniTrack: {
    height: 4,
    backgroundColor: '#E2E8F0',
    borderRadius: 2,
    overflow: 'hidden',
  },
  miniFill: {
    height: '100%',
    borderRadius: 2,
  },
  mealSection: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  mealHeaderBlock: {
    gap: 8,
  },
  mealHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  mealHeaderLeft: {
    flex: 1,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 8,
  },
  mealSubActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  mealTitle: {
    fontSize: 16.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  mealSubtotal: {
    fontSize: 12.5,
    color: '#64748B',
    fontWeight: '600',
  },
  mealHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  askMealChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
  },
  askMealChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0369A1',
  },
  addMealMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
  },
  addMealMiniText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  emptyMealHint: {
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
  },
  emptyMealText: {
    fontSize: 12.5,
    color: '#94A3B8',
  },
  groupList: {
    gap: 10,
  },
  dishCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  dishTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  dishTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  dishName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  dishBadge: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  dishBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#15803D',
  },
  dishMacroSummary: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 3,
  },
  dishActionIcons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  aiDishBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  aiDishBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
  },
  iconHit: {
    padding: 3,
  },
  itemsContainer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    paddingTop: 6,
    gap: 5,
  },
  itemLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 3,
  },
  itemLineName: {
    flex: 1,
    fontSize: 13.5,
    color: '#334155',
  },
  itemLineRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  itemLineGrams: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0F172A',
  },
  itemLineKcal: {
    fontSize: 12.5,
    color: '#64748B',
    minWidth: 56,
    textAlign: 'right',
  },
  floatingDock: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 12,
    flexDirection: 'row',
    gap: 10,
  },
  dockVoiceBtn: {
    flex: 1.6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16A34A',
    paddingVertical: 14,
    borderRadius: 16,
    shadowColor: '#16A34A',
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  dockVoiceText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  dockPickBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#0F172A',
    paddingVertical: 14,
    borderRadius: 16,
    elevation: 4,
  },
  dockPickText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    justifyContent: 'center',
    padding: 20,
  },
  calendarDialog: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
  },
  calHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  calHeaderTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  calWeekHeader: {
    flexDirection: 'row',
    marginBottom: 6,
  },
  calWeekHeaderText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  calGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  calCell: {
    width: '14.28%',
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  calCellSelected: {
    backgroundColor: '#16A34A',
  },
  calCellDay: {
    fontSize: 14,
    color: '#0F172A',
    fontWeight: '500',
  },
  calCellKcal: {
    fontSize: 9.5,
    color: '#16A34A',
    fontWeight: '600',
  },
  backTodayBtn: {
    marginTop: 12,
    alignItems: 'center',
    paddingVertical: 10,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
  },
  backTodayText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  editItemDialog: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    gap: 14,
  },
  editDialogTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  editInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  editGramsInput: {
    flex: 1,
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 18,
    fontWeight: '700',
    color: '#0F172A',
  },
  editUnitLabel: {
    fontSize: 16,
    fontWeight: '600',
    color: '#64748B',
  },
  editBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  deleteItemBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
  },
  deleteItemText: {
    color: '#DC2626',
    fontWeight: '700',
    fontSize: 14,
  },
  saveItemBtn: {
    flex: 1.4,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#16A34A',
    alignItems: 'center',
  },
  saveItemText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
});
