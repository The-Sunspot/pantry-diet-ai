import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useApp } from '../context/AppContext';
import { AddDishGroupInput } from '../db/database';
import { parseMealFromNaturalLanguageAsync } from '../services/aiService';
import {
  CATEGORY_LABELS,
  DayMealMutationOp,
  DishGroup,
  DraftDishGroup,
  Ingredient,
  IngredientCategory,
  MEAL_LABELS,
  MEAL_ORDER,
  MealType,
  SavedRecipe,
} from '../types/models';
import {
  computeMacrosForGrams,
  formatFriendlyDate,
  generateId,
  inferDefaultMealTypeByHour,
} from '../utils/nutrition';
import {
  SheetHorizontalScroll,
  SheetScrollView,
  SwipeableSheetModal,
} from './SwipeableSheetModal';
import { VoiceRecordButton } from './VoiceRecordButton';

type LoggerTab = 'voice_ai' | 'pantry_pick' | 'recipes';

interface AddMealModalProps {
  visible: boolean;
  initialTab?: LoggerTab;
  initialMealType?: MealType;
  initialModifyMode?: boolean;
  onAppliedMutations?: (snapshotBefore: DishGroup[], summary: string) => void;
  onClose: () => void;
}

export function AddMealModal({
  visible,
  initialTab = 'voice_ai',
  initialMealType,
  initialModifyMode = false,
  onAppliedMutations,
  onClose,
}: AddMealModalProps) {
  const {
    selectedDate,
    dayGroups,
    ingredients,
    recipes,
    providers,
    routing,
    addMealGroupsAction,
    applyDayMutationsAction,
    upsertIngredientAction,
    saveRecipeAction,
    refreshUsageSummary,
  } = useApp();

  const [tab, setTab] = useState<LoggerTab>(initialTab);
  const [mealType, setMealType] = useState<MealType>(
    initialMealType || inferDefaultMealTypeByHour()
  );
  const [modifyMode, setModifyMode] = useState(initialModifyMode);

  const [nlText, setNlText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [draftGroups, setDraftGroups] = useState<DraftDishGroup[]>([]);
  const [draftMutations, setDraftMutations] = useState<
    { id: string; selected: boolean; op: DayMealMutationOp }[]
  >([]);

  // 在草稿卡片里手动补加配料的展开组 ID
  const [addingToDraftGroupId, setAddingToDraftGroupId] = useState<
    string | null
  >(null);
  const [draftAddSearch, setDraftAddSearch] = useState('');

  // Tab 2: Pantry quick picker state
  const [searchQuery, setSearchQuery] = useState('');
  const [catFilter, setCatFilter] = useState<IngredientCategory | 'all'>('all');
  const [pickedItems, setPickedItems] = useState<
    { ingredient: Ingredient; gramsText: string }[]
  >([]);
  const [combineAsDish, setCombineAsDish] = useState(false);
  const [customDishName, setCustomDishName] = useState('');
  const [alsoSaveAsRecipe, setAlsoSaveAsRecipe] = useState(false);

  const [prevVisible, setPrevVisible] = useState(false);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setTab(initialTab);
      setMealType(initialMealType || inferDefaultMealTypeByHour());
      setModifyMode(initialModifyMode);
      setNlText('');
      setAiNote(null);
      setDraftGroups([]);
      setDraftMutations([]);
      setAddingToDraftGroupId(null);
      setDraftAddSearch('');
      setSearchQuery('');
      setCatFilter('all');
      setPickedItems([]);
      setCombineAsDish(false);
      setCustomDishName('');
      setAlsoSaveAsRecipe(false);
    }
  }

  const filteredIngredients = useMemo(() => {
    return ingredients.filter((ing) => {
      if (catFilter !== 'all' && ing.category !== catFilter) return false;
      if (
        searchQuery.trim() &&
        !ing.name.toLowerCase().includes(searchQuery.trim().toLowerCase()) &&
        !ing.brandOrNote
          .toLowerCase()
          .includes(searchQuery.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [ingredients, catFilter, searchQuery]);

  const draftQuickPantryList = useMemo(() => {
    const q = draftAddSearch.trim().toLowerCase();
    return ingredients
      .filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.brandOrNote.toLowerCase().includes(q)
      )
      .slice(0, 18);
  }, [ingredients, draftAddSearch]);

  const runAIParse = async (explicitInput?: string) => {
    const text = (explicitInput !== undefined ? explicitInput : nlText).trim();
    if (!text) return;

    setParsing(true);
    setDraftGroups([]);
    setDraftMutations([]);
    try {
      const res = await parseMealFromNaturalLanguageAsync({
        userInput: text,
        defaultMealType: mealType,
        existingDayGroups: dayGroups,
        forceModifyMode: modifyMode,
        pantryIngredients: ingredients,
        savedRecipes: recipes,
        providers,
        routing,
      });
      if (res.mealType) setMealType(res.mealType);
      setAiNote(res.summaryNote || null);

      if (res.intent === 'modify' && res.mutations && res.mutations.length > 0) {
        setDraftMutations(
          res.mutations.map((op) => ({
            id: generateId('mut'),
            selected: true,
            op,
          }))
        );
      } else {
        setDraftGroups(res.groups);
      }
      refreshUsageSummary();
    } catch (err: any) {
      Alert.alert('AI 解析失败', err?.message || '请检查设置页中的 API Key');
    } finally {
      setParsing(false);
    }
  };

  const confirmMutations = async () => {
    const selectedOps = draftMutations
      .filter((m) => m.selected)
      .map((m) => m.op);
    if (selectedOps.length === 0) return;

    const snapshotBefore: DishGroup[] = JSON.parse(JSON.stringify(dayGroups));
    await applyDayMutationsAction(selectedDate, selectedOps);
    onAppliedMutations?.(
      snapshotBefore,
      `已按语音完成 ${selectedOps.length} 项餐食修改`
    );
    onClose();
  };

  const updateDraftItemGrams = (
    groupId: string,
    itemId: string,
    val: string
  ) => {
    const gNum = Number(val);
    setDraftGroups((prev) =>
      prev.map((grp) =>
        grp.id !== groupId
          ? grp
          : {
              ...grp,
              items: grp.items.map((it) =>
                it.id !== itemId
                  ? it
                  : {
                      ...it,
                      grams: Number.isFinite(gNum) && gNum >= 0 ? gNum : 0,
                    }
              ),
            }
      )
    );
  };

  const addPantryIngToDraftGroup = (groupId: string, ing: Ingredient) => {
    setDraftGroups((prev) =>
      prev.map((grp) =>
        grp.id !== groupId
          ? grp
          : {
              ...grp,
              isSingleItem: false,
              items: [
                ...grp.items,
                {
                  id: generateId('dft_add'),
                  matchedIngredientId: ing.id,
                  ingredientName: ing.name,
                  isFromPantry: true,
                  grams: ing.defaultGrams,
                  unitLabel: ing.unitLabel,
                  caloriesPer100: ing.caloriesPer100,
                  proteinPer100: ing.proteinPer100,
                  fatPer100: ing.fatPer100,
                  carbsPer100: ing.carbsPer100,
                  sodiumPer100: ing.sodiumPer100,
                },
              ],
            }
      )
    );
  };

  const toggleSaveToPantryOnDraft = (groupId: string, itemId: string) => {
    setDraftGroups((prev) =>
      prev.map((grp) =>
        grp.id !== groupId
          ? grp
          : {
              ...grp,
              items: grp.items.map((it) =>
                it.id !== itemId
                  ? it
                  : { ...it, saveToPantry: !it.saveToPantry }
              ),
            }
      )
    );
  };

  const removeDraftItem = (groupId: string, itemId: string) => {
    setDraftGroups((prev) =>
      prev
        .map((grp) =>
          grp.id !== groupId
            ? grp
            : { ...grp, items: grp.items.filter((it) => it.id !== itemId) }
        )
        .filter((grp) => grp.items.length > 0)
    );
  };

  const confirmAIDraft = async () => {
    if (draftGroups.length === 0) return;

    const batch: AddDishGroupInput[] = [];
    for (const grp of draftGroups) {
      const finalItems: AddDishGroupInput['items'] = [];
      for (const it of grp.items) {
        if (it.grams <= 0) continue;
        let finalIngId = it.matchedIngredientId;
        if (!it.isFromPantry && it.saveToPantry) {
          const created = await upsertIngredientAction({
            name: it.ingredientName,
            brandOrNote: '记餐时顺手入库（公开标准营养值）',
            category: 'other',
            unitLabel: it.unitLabel,
            defaultGrams: it.grams,
            caloriesPer100: it.caloriesPer100,
            proteinPer100: it.proteinPer100,
            fatPer100: it.fatPer100,
            carbsPer100: it.carbsPer100,
            sodiumPer100: it.sodiumPer100,
            sourceType: 'public_standard',
            isPinned: true,
            usageCount: 1,
          });
          finalIngId = created.id;
        }
        finalItems.push({
          ingredientId: finalIngId,
          ingredientName: it.ingredientName,
          grams: it.grams,
          unitLabel: it.unitLabel,
          caloriesPer100: it.caloriesPer100,
          proteinPer100: it.proteinPer100,
          fatPer100: it.fatPer100,
          carbsPer100: it.carbsPer100,
          sodiumPer100: it.sodiumPer100,
        });
      }
      if (finalItems.length > 0) {
        batch.push({
          date: selectedDate,
          mealType,
          name: grp.name,
          isSingleItem: finalItems.length === 1 && grp.isSingleItem,
          note: grp.note,
          items: finalItems,
        });
      }
    }

    await addMealGroupsAction(batch);
    onClose();
  };

  const togglePickIngredient = (ing: Ingredient) => {
    setPickedItems((prev) => {
      const exists = prev.find((p) => p.ingredient.id === ing.id);
      if (exists) {
        return prev.filter((p) => p.ingredient.id !== ing.id);
      }
      return [
        ...prev,
        { ingredient: ing, gramsText: String(ing.defaultGrams) },
      ];
    });
  };

  const confirmPantryPick = async () => {
    const valid = pickedItems
      .map((p) => ({
        ing: p.ingredient,
        grams: Number(p.gramsText) || 0,
      }))
      .filter((p) => p.grams > 0);

    if (valid.length === 0) {
      Alert.alert('请点选至少一样食材并填写大于 0 的克数');
      return;
    }

    if (combineAsDish && valid.length >= 1) {
      const dishName =
        customDishName.trim() ||
        valid
          .slice(0, 2)
          .map((v) => v.ing.name.split('（')[0])
          .join('炒');

      const itemsPayload = valid.map((v) => ({
        ingredientId: v.ing.id,
        ingredientName: v.ing.name,
        grams: v.grams,
        unitLabel: v.ing.unitLabel,
        caloriesPer100: v.ing.caloriesPer100,
        proteinPer100: v.ing.proteinPer100,
        fatPer100: v.ing.fatPer100,
        carbsPer100: v.ing.carbsPer100,
        sodiumPer100: v.ing.sodiumPer100,
      }));

      await addMealGroupsAction([
        {
          date: selectedDate,
          mealType,
          name: dishName,
          isSingleItem: false,
          items: itemsPayload,
        },
      ]);

      if (alsoSaveAsRecipe) {
        await saveRecipeAction({
          name: dishName,
          note: '从厨房食材组合保存的常用菜谱',
          items: itemsPayload,
        });
      }
    } else {
      const batch: AddDishGroupInput[] = valid.map((v) => ({
        date: selectedDate,
        mealType,
        name: v.ing.name,
        isSingleItem: true,
        items: [
          {
            ingredientId: v.ing.id,
            ingredientName: v.ing.name,
            grams: v.grams,
            unitLabel: v.ing.unitLabel,
            caloriesPer100: v.ing.caloriesPer100,
            proteinPer100: v.ing.proteinPer100,
            fatPer100: v.ing.fatPer100,
            carbsPer100: v.ing.carbsPer100,
            sodiumPer100: v.ing.sodiumPer100,
          },
        ],
      }));
      await addMealGroupsAction(batch);
    }

    onClose();
  };

  const loadRecipeIntoDraft = (rec: SavedRecipe) => {
    setModifyMode(false);
    setDraftMutations([]);
    setDraftGroups([
      {
        id: generateId('rec_dft'),
        name: rec.name,
        isSingleItem: false,
        note: rec.note,
        items: rec.items.map((it) => ({
          id: generateId('rec_itm'),
          matchedIngredientId: it.ingredientId,
          ingredientName: it.ingredientName,
          isFromPantry: true,
          grams: it.grams,
          unitLabel: it.unitLabel,
          caloriesPer100: it.caloriesPer100,
          proteinPer100: it.proteinPer100,
          fatPer100: it.fatPer100,
          carbsPer100: it.carbsPer100,
          sodiumPer100: it.sodiumPer100,
        })),
      },
    ]);
    setAiNote(
      `已载入常用菜谱「${rec.name}」，可微调克数或点“+ 补加配料”后确认记入`
    );
    setTab('voice_ai');
  };

  const canParseNl = nlText.trim().length > 0 && !parsing;
  const selectedMutationCount = draftMutations.filter((m) => m.selected).length;

  return (
    <SwipeableSheetModal visible={visible} onClose={onClose} heightPercent={93}>
      <View style={styles.header}>
        <Pressable onPress={onClose} hitSlop={12}>
          <Text style={styles.cancelText}>关闭</Text>
        </Pressable>
        <View style={{ alignItems: 'center' }}>
          <Text style={styles.headerTitle}>
            {modifyMode ? '语音纠错修改已记餐食' : '记录与修改饮食'}
          </Text>
          <Text style={styles.headerDate}>
            {formatFriendlyDate(selectedDate)}
          </Text>
        </View>
        <View style={{ width: 36 }} />
      </View>

      {/* 餐次选择 */}
      <View style={styles.mealTypeBar}>
        {MEAL_ORDER.map((mt) => {
          const active = mealType === mt;
          return (
            <Pressable
              key={mt}
              onPress={() => setMealType(mt)}
              style={[styles.mealPill, active && styles.mealPillActive]}
            >
              <Text
                style={[
                  styles.mealPillText,
                  active && styles.mealPillTextActive,
                ]}
              >
                {MEAL_LABELS[mt]}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* 模式切换 */}
      <View style={styles.tabBar}>
        <Pressable
          onPress={() => setTab('voice_ai')}
          style={[styles.tabBtn, tab === 'voice_ai' && styles.tabBtnActive]}
        >
          <Ionicons
            name="mic-outline"
            size={16}
            color={tab === 'voice_ai' ? '#15803D' : '#64748B'}
          />
          <Text
            style={[styles.tabText, tab === 'voice_ai' && styles.tabTextActive]}
          >
            语音记餐 / 改餐
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setTab('pantry_pick')}
          style={[styles.tabBtn, tab === 'pantry_pick' && styles.tabBtnActive]}
        >
          <Ionicons
            name="flash-outline"
            size={16}
            color={tab === 'pantry_pick' ? '#15803D' : '#64748B'}
          />
          <Text
            style={[
              styles.tabText,
              tab === 'pantry_pick' && styles.tabTextActive,
            ]}
          >
            厨房点选 ({pickedItems.length})
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setTab('recipes')}
          style={[styles.tabBtn, tab === 'recipes' && styles.tabBtnActive]}
        >
          <Ionicons
            name="restaurant-outline"
            size={16}
            color={tab === 'recipes' ? '#15803D' : '#64748B'}
          />
          <Text
            style={[styles.tabText, tab === 'recipes' && styles.tabTextActive]}
          >
            常用菜谱
          </Text>
        </Pressable>
      </View>

      {tab === 'voice_ai' && (
        <SheetScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.voiceBox}>
            <Text style={styles.voiceGuide}>
              {modifyMode
                ? `直接说出要怎么修改${MEAL_LABELS[mealType]}（如：“把大米改成 80 克，给西红柿炒蛋补上 15 克蚝油，删掉番茄酱”）：`
                : '既可语音新记一顿饭，也可直接说“把刚才午餐的米改成 80 克、补上 15 克蚝油”让 AI 修改已有记录：'}
            </Text>
            <VoiceRecordButton
              label={
                modifyMode
                  ? '点击或按住说出修改内容'
                  : '点击或按住说话（支持记新餐 & 改错漏）'
              }
              onTranscribed={(txt) => {
                const combined = nlText ? `${nlText}，${txt}` : txt;
                setNlText(combined);
                runAIParse(combined);
              }}
            />
            <TextInput
              style={styles.nlInput}
              multiline
              value={nlText}
              onChangeText={setNlText}
              placeholder={
                modifyMode
                  ? '例如：刚才午餐的西红柿炒蛋少算了 15 克蚝油，大米不是 110 克是 80 克'
                  : '新记：中午做了西红柿炒蛋，110克我的米，两个蛋，20克番茄酱...\n或修改：把中午的大米改成80克，西红柿炒蛋加上15克蚝油'
              }
              placeholderTextColor="#94A3B8"
            />
            <Pressable
              style={[
                styles.parseBtn,
                !nlText.trim() && !parsing && styles.parseBtnInactive,
                parsing && { opacity: 0.7 },
              ]}
              onPress={() => runAIParse()}
              disabled={!canParseNl}
            >
              {parsing ? (
                <View style={styles.rowCenter}>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                  <Text style={styles.parseBtnText}>
                    AI 正在理解指令并匹配厨房食材...
                  </Text>
                </View>
              ) : (
                <View style={styles.rowCenter}>
                  <Ionicons
                    name="sparkles"
                    size={16}
                    color={nlText.trim() ? '#FFFFFF' : '#94A3B8'}
                  />
                  <Text
                    style={[
                      styles.parseBtnText,
                      !nlText.trim() && { color: '#94A3B8' },
                    ]}
                  >
                    AI 智能解析（自动识别新增或修改）
                  </Text>
                </View>
              )}
            </Pressable>
          </View>

          {aiNote && (
            <View style={styles.noteBanner}>
              <Ionicons name="information-circle" size={18} color="#15803D" />
              <Text style={styles.noteBannerText}>{aiNote}</Text>
            </View>
          )}

          {/* 识别到“修改已有记录”时的变更预览卡片 */}
          {draftMutations.length > 0 && (
            <View style={styles.draftCard}>
              <View style={styles.draftHeader}>
                <Text style={styles.draftTitleInput}>
                  待应用的记录修改（{selectedMutationCount} 项）
                </Text>
                <Text style={styles.draftTag}>智能改餐</Text>
              </View>

              {draftMutations.map((m) => (
                <Pressable
                  key={m.id}
                  style={styles.mutRow}
                  onPress={() =>
                    setDraftMutations((prev) =>
                      prev.map((x) =>
                        x.id === m.id ? { ...x, selected: !x.selected } : x
                      )
                    )
                  }
                >
                  <Ionicons
                    name={m.selected ? 'checkbox' : 'square-outline'}
                    size={21}
                    color={m.selected ? '#16A34A' : '#94A3B8'}
                  />
                  <Text
                    style={[
                      styles.mutDescText,
                      !m.selected && {
                        textDecorationLine: 'line-through',
                        color: '#94A3B8',
                      },
                    ]}
                  >
                    {m.op.description}
                  </Text>
                </Pressable>
              ))}

              <Pressable
                style={[
                  styles.confirmBtn,
                  selectedMutationCount === 0 && { opacity: 0.45 },
                ]}
                disabled={selectedMutationCount === 0}
                onPress={confirmMutations}
              >
                <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
                <Text style={styles.confirmBtnText}>
                  确认应用 {selectedMutationCount} 项修改
                </Text>
              </Pressable>
            </View>
          )}

          {/* 识别到“新记餐食”时的草稿卡片（支持在草稿卡内手动 + 补加漏记调料！） */}
          {draftGroups.map((grp) => {
            const isAddingHere = addingToDraftGroupId === grp.id;
            return (
              <View key={grp.id} style={styles.draftCard}>
                <View style={styles.draftHeader}>
                  <TextInput
                    style={styles.draftTitleInput}
                    value={grp.name}
                    onChangeText={(txt) =>
                      setDraftGroups((prev) =>
                        prev.map((g) =>
                          g.id === grp.id ? { ...g, name: txt } : g
                        )
                      )
                    }
                  />
                  <Text style={styles.draftTag}>
                    {grp.isSingleItem ? '单品' : '菜品组合'}
                  </Text>
                </View>

                {grp.items.map((it) => {
                  const macros = computeMacrosForGrams(it.grams, it);
                  return (
                    <View key={it.id} style={styles.draftItemBlock}>
                      <View style={styles.draftItemRow}>
                        <View style={{ flex: 1 }}>
                          <View style={styles.itemTitleRow}>
                            <Text style={styles.draftItemName}>
                              {it.ingredientName}
                            </Text>
                            <View
                              style={[
                                styles.sourceBadge,
                                it.isFromPantry
                                  ? styles.sourceBadgePantry
                                  : styles.sourceBadgePublic,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.sourceBadgeText,
                                  it.isFromPantry
                                    ? { color: '#15803D' }
                                    : { color: '#B45309' },
                                ]}
                              >
                                {it.isFromPantry ? '已匹配厨房' : '公开标准值'}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.draftMacroLine}>
                            {macros.calories} kcal · 蛋白 {macros.protein}g ·
                            脂肪 {macros.fat}g · 碳水 {macros.carbs}g · 钠{' '}
                            {macros.sodium}mg
                          </Text>
                        </View>

                        <View style={styles.gramInputWrap}>
                          <TextInput
                            style={styles.gramInput}
                            keyboardType="decimal-pad"
                            value={String(it.grams)}
                            onChangeText={(v) =>
                              updateDraftItemGrams(grp.id, it.id, v)
                            }
                          />
                          <Text style={styles.unitText}>{it.unitLabel}</Text>
                        </View>

                        <Pressable
                          onPress={() => removeDraftItem(grp.id, it.id)}
                          hitSlop={8}
                        >
                          <Ionicons
                            name="trash-outline"
                            size={18}
                            color="#EF4444"
                          />
                        </Pressable>
                      </View>

                      {!it.isFromPantry && (
                        <Pressable
                          style={styles.saveToPantryRow}
                          onPress={() =>
                            toggleSaveToPantryOnDraft(grp.id, it.id)
                          }
                        >
                          <Ionicons
                            name={
                              it.saveToPantry ? 'checkbox' : 'square-outline'
                            }
                            size={17}
                            color={it.saveToPantry ? '#16A34A' : '#64748B'}
                          />
                          <Text style={styles.saveToPantryText}>
                            顺便将「{it.ingredientName}」加入我的厨房食材库
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}

                {/* 在草稿卡片底部直接手动补加漏说的配料（如蚝油、生抽） */}
                <Pressable
                  style={styles.addMoreToDraftBtn}
                  onPress={() => {
                    setAddingToDraftGroupId(isAddingHere ? null : grp.id);
                    setDraftAddSearch('');
                  }}
                >
                  <Ionicons
                    name={isAddingHere ? 'chevron-up' : 'add-circle-outline'}
                    size={16}
                    color="#15803D"
                  />
                  <Text style={styles.addMoreToDraftText}>
                    {isAddingHere ? '收起厨房配料列表' : '补加漏记的食材或调料（如蚝油）'}
                  </Text>
                </Pressable>

                {isAddingHere && (
                  <View style={styles.inlinePantryBox}>
                    <TextInput
                      style={styles.inlineSearchInput}
                      value={draftAddSearch}
                      onChangeText={setDraftAddSearch}
                      placeholder="搜厨房调料或食材..."
                      placeholderTextColor="#94A3B8"
                    />
                    <View style={styles.inlineChipWrap}>
                      {draftQuickPantryList.map((ing) => (
                        <Pressable
                          key={ing.id}
                          style={styles.inlineIngChip}
                          onPress={() => addPantryIngToDraftGroup(grp.id, ing)}
                        >
                          <Ionicons name="add" size={13} color="#15803D" />
                          <Text style={styles.inlineIngChipText}>
                            {ing.name} ({ing.defaultGrams}
                            {ing.unitLabel})
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}
              </View>
            );
          })}

          {draftGroups.length > 0 && (
            <Pressable style={styles.confirmBtn} onPress={confirmAIDraft}>
              <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
              <Text style={styles.confirmBtnText}>
                确认记入{MEAL_LABELS[mealType]}
              </Text>
            </Pressable>
          )}
        </SheetScrollView>
      )}

      {tab === 'pantry_pick' && (
        <View style={{ flex: 1 }}>
          <View style={styles.searchBarWrap}>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={16} color="#94A3B8" />
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="搜索我的厨房食材或调料..."
                placeholderTextColor="#94A3B8"
              />
            </View>
            <SheetHorizontalScroll contentContainerStyle={styles.catScroll}>
              <Pressable
                onPress={() => setCatFilter('all')}
                style={[
                  styles.catChip,
                  catFilter === 'all' && styles.catChipActive,
                ]}
              >
                <Text
                  style={[
                    styles.catChipText,
                    catFilter === 'all' && styles.catChipTextActive,
                  ]}
                >
                  全部置顶优先
                </Text>
              </Pressable>
              {(Object.keys(CATEGORY_LABELS) as IngredientCategory[]).map(
                (c) => (
                  <Pressable
                    key={c}
                    onPress={() => setCatFilter(c)}
                    style={[
                      styles.catChip,
                      catFilter === c && styles.catChipActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.catChipText,
                        catFilter === c && styles.catChipTextActive,
                      ]}
                    >
                      {CATEGORY_LABELS[c]}
                    </Text>
                  </Pressable>
                )
              )}
            </SheetHorizontalScroll>
          </View>

          <SheetScrollView
            style={styles.scroll}
            contentContainerStyle={{ padding: 14, paddingBottom: 24, gap: 10 }}
            keyboardShouldPersistTaps="handled"
          >
            {pickedItems.length > 0 && (
              <View style={styles.basketCard}>
                <Text style={styles.basketTitle}>
                  已选食材 ({pickedItems.length}) · 输入本次用量
                </Text>
                {pickedItems.map((p) => {
                  const g = Number(p.gramsText) || 0;
                  const m = computeMacrosForGrams(g, p.ingredient);
                  return (
                    <View key={p.ingredient.id} style={styles.basketRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.basketName}>
                          {p.ingredient.name}
                        </Text>
                        <Text style={styles.basketSub}>
                          {m.calories} kcal · 钠 {m.sodium}mg
                        </Text>
                      </View>
                      <View style={styles.gramInputWrap}>
                        <TextInput
                          style={styles.gramInput}
                          value={p.gramsText}
                          keyboardType="decimal-pad"
                          onChangeText={(val) =>
                            setPickedItems((prev) =>
                              prev.map((x) =>
                                x.ingredient.id === p.ingredient.id
                                  ? { ...x, gramsText: val }
                                  : x
                              )
                            )
                          }
                        />
                        <Text style={styles.unitText}>
                          {p.ingredient.unitLabel}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => togglePickIngredient(p.ingredient)}
                      >
                        <Ionicons
                          name="close-circle"
                          size={20}
                          color="#94A3B8"
                        />
                      </Pressable>
                    </View>
                  );
                })}

                {pickedItems.length > 1 && (
                  <View style={styles.combineBox}>
                    <View style={styles.combineSwitchRow}>
                      <Text style={styles.combineLabel}>
                        合成为一道菜记录（方便 AI 点评食谱）
                      </Text>
                      <Switch
                        value={combineAsDish}
                        onValueChange={setCombineAsDish}
                        trackColor={{ false: '#CBD5E1', true: '#22C55E' }}
                      />
                    </View>
                    {combineAsDish && (
                      <>
                        <TextInput
                          style={styles.dishNameInput}
                          value={customDishName}
                          onChangeText={setCustomDishName}
                          placeholder="输入菜名，如：西红柿炒鸡蛋"
                          placeholderTextColor="#94A3B8"
                        />
                        <Pressable
                          style={styles.saveToPantryRow}
                          onPress={() => setAlsoSaveAsRecipe(!alsoSaveAsRecipe)}
                        >
                          <Ionicons
                            name={
                              alsoSaveAsRecipe ? 'checkbox' : 'square-outline'
                            }
                            size={18}
                            color={alsoSaveAsRecipe ? '#16A34A' : '#64748B'}
                          />
                          <Text style={styles.saveToPantryText}>
                            同时保存为「常用菜谱」，下次一键复用
                          </Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                )}

                <Pressable
                  style={styles.confirmBtn}
                  onPress={confirmPantryPick}
                >
                  <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
                  <Text style={styles.confirmBtnText}>
                    记入{MEAL_LABELS[mealType]}
                  </Text>
                </Pressable>
              </View>
            )}

            {filteredIngredients.map((ing) => {
              const selected = pickedItems.some(
                (p) => p.ingredient.id === ing.id
              );
              return (
                <Pressable
                  key={ing.id}
                  onPress={() => togglePickIngredient(ing)}
                  style={[
                    styles.pantryPickItem,
                    selected && styles.pantryPickItemSelected,
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <View style={styles.itemTitleRow}>
                      {ing.isPinned && (
                        <View style={styles.pinBadge}>
                          <MaterialCommunityIcons
                            name="pin"
                            size={11}
                            color="#15803D"
                          />
                          <Text style={styles.pinBadgeText}>置顶</Text>
                        </View>
                      )}
                      <Text style={styles.pantryName}>{ing.name}</Text>
                    </View>
                    <Text style={styles.pantryMeta}>
                      每100{ing.unitLabel}：{ing.caloriesPer100} kcal · P{' '}
                      {ing.proteinPer100}g · F {ing.fatPer100}g · C{' '}
                      {ing.carbsPer100}g · 钠 {ing.sodiumPer100}mg
                    </Text>
                  </View>
                  <Ionicons
                    name={selected ? 'checkmark-circle' : 'add-circle-outline'}
                    size={26}
                    color={selected ? '#16A34A' : '#94A3B8'}
                  />
                </Pressable>
              );
            })}
          </SheetScrollView>
        </View>
      )}

      {tab === 'recipes' && (
        <SheetScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
        >
          {recipes.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="book-outline" size={40} color="#CBD5E1" />
              <Text style={styles.emptyText}>
                还没有保存常用菜谱。你可以在今日饮食卡片上点书签图标，或在厨房点选组合时勾选保存。
              </Text>
            </View>
          ) : (
            recipes.map((rec) => (
              <Pressable
                key={rec.id}
                style={styles.recipeCard}
                onPress={() => loadRecipeIntoDraft(rec)}
              >
                <View style={styles.recipeHeader}>
                  <Text style={styles.recipeTitle}>{rec.name}</Text>
                  <View style={styles.useRecipeBtn}>
                    <Text style={styles.useRecipeBtnText}>选用并微调克数</Text>
                  </View>
                </View>
                {rec.note ? (
                  <Text style={styles.recipeNote}>{rec.note}</Text>
                ) : null}
                <Text style={styles.recipeItemsText}>
                  配料：
                  {rec.items
                    .map((i) => `${i.ingredientName} ${i.grams}${i.unitLabel}`)
                    .join(' + ')}
                </Text>
              </Pressable>
            ))
          )}
        </SheetScrollView>
      )}
    </SwipeableSheetModal>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
    paddingTop: 4,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  headerDate: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 1,
  },
  cancelText: {
    fontSize: 15.5,
    color: '#64748B',
  },
  mealTypeBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    gap: 8,
  },
  mealPill: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  mealPillActive: {
    backgroundColor: '#16A34A',
  },
  mealPillText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#475569',
  },
  mealPillTextActive: {
    color: '#FFFFFF',
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingBottom: 10,
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
  },
  tabBtnActive: {
    backgroundColor: '#DCFCE7',
  },
  tabText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  tabTextActive: {
    color: '#15803D',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 14,
  },
  voiceBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    gap: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  voiceGuide: {
    fontSize: 13,
    color: '#475569',
    lineHeight: 19,
  },
  nlInput: {
    minHeight: 82,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 12,
    fontSize: 14,
    color: '#0F172A',
    textAlignVertical: 'top',
  },
  parseBtn: {
    backgroundColor: '#0F172A',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  parseBtnInactive: {
    backgroundColor: '#E2E8F0',
  },
  rowCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  parseBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  noteBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#DCFCE7',
    padding: 11,
    borderRadius: 12,
  },
  noteBannerText: {
    flex: 1,
    fontSize: 13,
    color: '#14532D',
    fontWeight: '500',
  },
  draftCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 10,
  },
  draftHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
    paddingBottom: 8,
  },
  draftTitleInput: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
    paddingVertical: 2,
  },
  draftTag: {
    fontSize: 11.5,
    color: '#15803D',
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    fontWeight: '600',
  },
  mutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
  },
  mutDescText: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  draftItemBlock: {
    gap: 6,
    paddingVertical: 4,
  },
  draftItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  itemTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  draftItemName: {
    fontSize: 14.5,
    fontWeight: '600',
    color: '#1E293B',
  },
  sourceBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  sourceBadgePantry: {
    backgroundColor: '#DCFCE7',
  },
  sourceBadgePublic: {
    backgroundColor: '#FEF3C7',
  },
  sourceBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  draftMacroLine: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  gramInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  gramInput: {
    minWidth: 46,
    textAlign: 'right',
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    paddingVertical: 2,
  },
  unitText: {
    fontSize: 12.5,
    color: '#64748B',
    marginLeft: 3,
  },
  saveToPantryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  saveToPantryText: {
    fontSize: 12.5,
    color: '#475569',
  },
  addMoreToDraftBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#86EFAC',
  },
  addMoreToDraftText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  inlinePantryBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 10,
    padding: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  inlineSearchInput: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    color: '#0F172A',
  },
  inlineChipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  inlineIngChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  inlineIngChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#14532D',
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#16A34A',
    borderRadius: 14,
    paddingVertical: 14,
    marginTop: 4,
  },
  confirmBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  searchBarWrap: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
    gap: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#0F172A',
    paddingVertical: 0,
  },
  catScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
  },
  catChipActive: {
    backgroundColor: '#0F172A',
  },
  catChipText: {
    fontSize: 12.5,
    color: '#475569',
    fontWeight: '500',
  },
  catChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  basketCard: {
    backgroundColor: '#F0FDF4',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#86EFAC',
    gap: 10,
  },
  basketTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#14532D',
  },
  basketRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    padding: 10,
    borderRadius: 10,
  },
  basketName: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  basketSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  combineBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  combineSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  combineLabel: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#1E293B',
  },
  dishNameInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    color: '#0F172A',
  },
  pantryPickItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 13,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  pantryPickItemSelected: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  pinBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  pinBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#15803D',
  },
  pantryName: {
    fontSize: 15,
    fontWeight: '600',
    color: '#0F172A',
  },
  pantryMeta: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 4,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 12,
  },
  emptyText: {
    fontSize: 14,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 20,
  },
  recipeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  recipeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  recipeTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  useRecipeBtn: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  useRecipeBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  recipeNote: {
    fontSize: 12.5,
    color: '#64748B',
  },
  recipeItemsText: {
    fontSize: 13,
    color: '#334155',
    lineHeight: 19,
  },
});
