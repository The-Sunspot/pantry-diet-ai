import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useApp } from '../context/AppContext';
import { editSingleDishOrRecipeWithAIAsync } from '../services/aiService';
import {
  CATEGORY_LABELS,
  DishGroup,
  Ingredient,
  IngredientCategory,
  MEAL_LABELS,
  MEAL_ORDER,
  MealType,
  SavedRecipe,
} from '../types/models';
import {
  computeMacrosForGrams,
  generateId,
  sumMealItems,
} from '../utils/nutrition';
import {
  SheetHorizontalScroll,
  SheetScrollView,
  SwipeableSheetModal,
} from './SwipeableSheetModal';
import { VoiceRecordButton } from './VoiceRecordButton';

export type DishEditorTarget =
  | { mode: 'logged_dish'; group: DishGroup }
  | { mode: 'saved_recipe'; recipe: SavedRecipe }
  | null;

interface EditableItem {
  localId: string;
  ingredientId: string | null;
  ingredientName: string;
  gramsText: string;
  unitLabel: 'g' | 'ml';
  caloriesPer100: number;
  proteinPer100: number;
  fatPer100: number;
  carbsPer100: number;
  sodiumPer100: number;
}

interface DishEditorModalProps {
  target: DishEditorTarget;
  onClose: () => void;
}

export function DishEditorModal({ target, onClose }: DishEditorModalProps) {
  const {
    ingredients,
    providers,
    routing,
    updateDishGroupFullAction,
    removeDishGroupAction,
    saveRecipeAction,
    refreshUsageSummary,
  } = useApp();

  const [dishName, setDishName] = useState('');
  const [dishNote, setDishNote] = useState('');
  const [mealType, setMealType] = useState<MealType>('lunch');
  const [items, setItems] = useState<EditableItem[]>([]);

  // AI Voice / Text quick edit state
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiWorking, setAiWorking] = useState(false);
  const [aiSummaryBanner, setAiSummaryBanner] = useState<string | null>(null);

  // Manual add ingredient picker state
  const [showPantryPicker, setShowPantryPicker] = useState(true);
  const [pantrySearch, setPantrySearch] = useState('');
  const [pantryCat, setPantryCat] = useState<IngredientCategory | 'all'>('all');

  // Manual custom outside-pantry item form
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customGrams, setCustomGrams] = useState('50');
  const [customKcal100, setCustomKcal100] = useState('100');
  const [customSodium100, setCustomSodium100] = useState('0');

  const targetSig = target
    ? target.mode === 'logged_dish'
      ? `dish_${target.group.id}`
      : `rec_${target.recipe.id}`
    : 'closed';
  const [prevSig, setPrevSig] = useState('closed');

  if (targetSig !== prevSig) {
    setPrevSig(targetSig);
    if (target) {
      setAiInstruction('');
      setAiSummaryBanner(null);
      setPantrySearch('');
      setPantryCat('all');
      setShowPantryPicker(true);
      setShowCustomForm(false);

      if (target.mode === 'logged_dish') {
        const g = target.group;
        setDishName(g.name);
        setDishNote(g.note || '');
        setMealType(g.mealType);
        setItems(
          g.items.map((it) => ({
            localId: it.id,
            ingredientId: it.ingredientId,
            ingredientName: it.ingredientName,
            gramsText: String(it.grams),
            unitLabel: it.unitLabel,
            caloriesPer100: it.caloriesPer100,
            proteinPer100: it.proteinPer100,
            fatPer100: it.fatPer100,
            carbsPer100: it.carbsPer100,
            sodiumPer100: it.sodiumPer100,
          }))
        );
      } else {
        const r = target.recipe;
        setDishName(r.name);
        setDishNote(r.note || '');
        setItems(
          r.items.map((it) => ({
            localId: generateId('e_rec'),
            ingredientId: it.ingredientId,
            ingredientName: it.ingredientName,
            gramsText: String(it.grams),
            unitLabel: it.unitLabel,
            caloriesPer100: it.caloriesPer100,
            proteinPer100: it.proteinPer100,
            fatPer100: it.fatPer100,
            carbsPer100: it.carbsPer100,
            sodiumPer100: it.sodiumPer100,
          }))
        );
      }
    }
  }

  const computedTotal = useMemo(() => {
    const list = items.map((it) =>
      computeMacrosForGrams(Number(it.gramsText) || 0, it)
    );
    return sumMealItems(list);
  }, [items]);

  const filteredPantry = useMemo(() => {
    return ingredients.filter((ing) => {
      if (pantryCat !== 'all' && ing.category !== pantryCat) return false;
      if (
        pantrySearch.trim() &&
        !ing.name.toLowerCase().includes(pantrySearch.trim().toLowerCase()) &&
        !ing.brandOrNote
          .toLowerCase()
          .includes(pantrySearch.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [ingredients, pantryCat, pantrySearch]);

  const handleAddFromPantry = (ing: Ingredient) => {
    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (x) =>
          x.ingredientId === ing.id ||
          x.ingredientName.trim() === ing.name.trim()
      );
      if (existingIdx !== -1) {
        // 已在配料中则累加一次默认克数
        return prev.map((x, i) =>
          i === existingIdx
            ? {
                ...x,
                gramsText: String(
                  Math.round(
                    ((Number(x.gramsText) || 0) + ing.defaultGrams) * 10
                  ) / 10
                ),
              }
            : x
        );
      }
      return [
        ...prev,
        {
          localId: generateId('add_ing'),
          ingredientId: ing.id,
          ingredientName: ing.name,
          gramsText: String(ing.defaultGrams),
          unitLabel: ing.unitLabel,
          caloriesPer100: ing.caloriesPer100,
          proteinPer100: ing.proteinPer100,
          fatPer100: ing.fatPer100,
          carbsPer100: ing.carbsPer100,
          sodiumPer100: ing.sodiumPer100,
        },
      ];
    });
  };

  const handleAddCustomItem = () => {
    if (!customName.trim()) {
      Alert.alert('请填写配料名称');
      return;
    }
    setItems((prev) => [
      ...prev,
      {
        localId: generateId('cus_ing'),
        ingredientId: null,
        ingredientName: customName.trim(),
        gramsText: String(Math.max(1, Number(customGrams) || 50)),
        unitLabel: 'g',
        caloriesPer100: Math.max(0, Number(customKcal100) || 0),
        proteinPer100: 0,
        fatPer100: 0,
        carbsPer100: 0,
        sodiumPer100: Math.max(0, Number(customSodium100) || 0),
      },
    ]);
    setCustomName('');
    setShowCustomForm(false);
  };

  const runAIEdit = async (explicitText?: string) => {
    const instruction = (
      explicitText !== undefined ? explicitText : aiInstruction
    ).trim();
    if (!instruction) return;

    setAiWorking(true);
    setAiSummaryBanner(null);
    try {
      const res = await editSingleDishOrRecipeWithAIAsync({
        dishName,
        dishNote,
        currentItems: items.map((it) => ({
          ingredientId: it.ingredientId,
          ingredientName: it.ingredientName,
          grams: Number(it.gramsText) || 0,
          unitLabel: it.unitLabel,
          caloriesPer100: it.caloriesPer100,
          proteinPer100: it.proteinPer100,
          fatPer100: it.fatPer100,
          carbsPer100: it.carbsPer100,
          sodiumPer100: it.sodiumPer100,
        })),
        userInstruction: instruction,
        pantryIngredients: ingredients,
        providers,
        routing,
      });

      setDishName(res.name);
      setDishNote(res.note);
      setItems(
        res.items.map((it) => ({
          localId: generateId('ai_itm'),
          ingredientId: it.ingredientId,
          ingredientName: it.ingredientName,
          gramsText: String(it.grams),
          unitLabel: it.unitLabel,
          caloriesPer100: it.caloriesPer100,
          proteinPer100: it.proteinPer100,
          fatPer100: it.fatPer100,
          carbsPer100: it.carbsPer100,
          sodiumPer100: it.sodiumPer100,
        }))
      );
      setAiSummaryBanner(res.summaryNote);
      setAiInstruction('');
      refreshUsageSummary();
    } catch (err: any) {
      Alert.alert(
        'AI 修改失败',
        err?.message || '请检查「AI 与设置」中的 API Key'
      );
    } finally {
      setAiWorking(false);
    }
  };

  const handleSave = async () => {
    if (!target) return;
    const validItems = items
      .map((it) => ({
        ingredientId: it.ingredientId,
        ingredientName: it.ingredientName.trim(),
        grams: Number(it.gramsText) || 0,
        unitLabel: it.unitLabel,
        caloriesPer100: it.caloriesPer100,
        proteinPer100: it.proteinPer100,
        fatPer100: it.fatPer100,
        carbsPer100: it.carbsPer100,
        sodiumPer100: it.sodiumPer100,
      }))
      .filter((it) => it.ingredientName.length > 0 && it.grams > 0);

    if (validItems.length === 0) {
      if (target.mode === 'logged_dish') {
        Alert.alert('配料已清空', '确定直接删除这道菜的记录吗？', [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: async () => {
              await removeDishGroupAction(target.group.id);
              onClose();
            },
          },
        ]);
      } else {
        Alert.alert('请至少保留一项大于 0 克的配料');
      }
      return;
    }

    const finalName = dishName.trim() || validItems[0].ingredientName;

    if (target.mode === 'logged_dish') {
      await updateDishGroupFullAction(target.group.id, {
        name: finalName,
        mealType,
        note: dishNote,
        isSingleItem: validItems.length === 1 && target.group.isSingleItem,
        items: validItems,
      });
    } else {
      await saveRecipeAction({
        id: target.recipe.id,
        name: finalName,
        note: dishNote,
        usageCount: target.recipe.usageCount,
        items: validItems,
      });
    }
    onClose();
  };

  const canRunAi = aiInstruction.trim().length > 0 && !aiWorking;

  return (
    <SwipeableSheetModal
      visible={Boolean(target)}
      onClose={onClose}
      heightPercent={93}
    >
      {target && (
        <View style={{ flex: 1 }}>
          {/* Header */}
          <View style={styles.header}>
            <Pressable onPress={onClose} hitSlop={12}>
              <Text style={styles.cancelText}>取消</Text>
            </Pressable>
            <Text style={styles.headerTitle}>
              {target.mode === 'logged_dish' ? '编辑已记菜品' : '编辑常用菜谱'}
            </Text>
            <Pressable onPress={handleSave} hitSlop={12}>
              <Text style={styles.saveText}>保存修改</Text>
            </Pressable>
          </View>

          <SheetScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {/* 1. AI 语音一句话改配料 */}
            <View style={styles.aiBox}>
              <View style={styles.aiTitleRow}>
                <Ionicons name="sparkles" size={16} color="#15803D" />
                <Text style={styles.aiTitle}>
                  语音或打字让 AI 帮你增删改配料
                </Text>
              </View>
              <View style={styles.aiInputRow}>
                <TextInput
                  style={styles.aiInput}
                  value={aiInstruction}
                  onChangeText={setAiInstruction}
                  placeholder="例如：少算了 15 克蚝油，油改成 8 克，删掉番茄酱"
                  placeholderTextColor="#94A3B8"
                  multiline
                />
                <VoiceRecordButton
                  compact
                  onTranscribed={(txt) => {
                    const merged = aiInstruction
                      ? `${aiInstruction}，${txt}`
                      : txt;
                    setAiInstruction(merged);
                    runAIEdit(merged);
                  }}
                />
              </View>
              <Pressable
                style={[
                  styles.aiApplyBtn,
                  !canRunAi && !aiWorking && styles.aiApplyBtnDisabled,
                ]}
                disabled={!canRunAi}
                onPress={() => runAIEdit()}
              >
                {aiWorking ? (
                  <View style={styles.rowCenter}>
                    <ActivityIndicator size="small" color="#FFFFFF" />
                    <Text style={styles.aiApplyText}>
                      AI 正在匹配厨房食材并更新配料...
                    </Text>
                  </View>
                ) : (
                  <Text
                    style={[
                      styles.aiApplyText,
                      !canRunAi && { color: '#94A3B8' },
                    ]}
                  >
                    AI 自动修改配料清单
                  </Text>
                )}
              </Pressable>

              {aiSummaryBanner && (
                <View style={styles.bannerBox}>
                  <Ionicons name="checkmark-circle" size={16} color="#15803D" />
                  <Text style={styles.bannerText}>{aiSummaryBanner}</Text>
                </View>
              )}
            </View>

            {/* 2. 菜名、餐次与当前配料明细 */}
            <View style={styles.card}>
              <Text style={styles.fieldLabel}>菜品名称</Text>
              <TextInput
                style={styles.nameInput}
                value={dishName}
                onChangeText={setDishName}
                placeholder="输入菜名"
              />

              {target.mode === 'logged_dish' && (
                <View style={styles.mealSwitchRow}>
                  {MEAL_ORDER.map((mt) => {
                    const active = mealType === mt;
                    return (
                      <Pressable
                        key={mt}
                        style={[
                          styles.mealChip,
                          active && styles.mealChipActive,
                        ]}
                        onPress={() => setMealType(mt)}
                      >
                        <Text
                          style={[
                            styles.mealChipText,
                            active && styles.mealChipTextActive,
                          ]}
                        >
                          {MEAL_LABELS[mt]}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              <View style={styles.liveSummaryStrip}>
                <Text style={styles.liveKcal}>{computedTotal.calories} kcal</Text>
                <Text style={styles.liveMacros}>
                  蛋白 {computedTotal.protein}g · 脂肪 {computedTotal.fat}g · 碳水{' '}
                  {computedTotal.carbs}g · 钠 {computedTotal.sodium}mg
                </Text>
              </View>

              <Text style={styles.sectionTitle}>
                当前配料与调料（共 {items.length} 项，可直接改数字或删除）
              </Text>

              {items.length === 0 ? (
                <Text style={styles.emptyHint}>
                  当前没有配料，请在下方点选厨房食材或用上方语音补加
                </Text>
              ) : (
                items.map((it) => {
                  const m = computeMacrosForGrams(
                    Number(it.gramsText) || 0,
                    it
                  );
                  return (
                    <View key={it.localId} style={styles.itemRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.itemName}>{it.ingredientName}</Text>
                        <Text style={styles.itemSub}>
                          {m.calories} kcal · 钠 {m.sodium}mg
                        </Text>
                      </View>

                      <View style={styles.gramBox}>
                        <TextInput
                          style={styles.gramInput}
                          value={it.gramsText}
                          keyboardType="decimal-pad"
                          onChangeText={(val) =>
                            setItems((prev) =>
                              prev.map((x) =>
                                x.localId === it.localId
                                  ? { ...x, gramsText: val }
                                  : x
                              )
                            )
                          }
                        />
                        <Text style={styles.unitLabel}>{it.unitLabel}</Text>
                      </View>

                      <Pressable
                        hitSlop={10}
                        onPress={() =>
                          setItems((prev) =>
                            prev.filter((x) => x.localId !== it.localId)
                          )
                        }
                      >
                        <Ionicons
                          name="remove-circle"
                          size={22}
                          color="#EF4444"
                        />
                      </Pressable>
                    </View>
                  );
                })
              )}
            </View>

            {/* 3. 手动补加漏记的食材或调料（如蚝油、生抽等） */}
            <View style={styles.card}>
              <View style={styles.addHeaderRow}>
                <Pressable
                  style={styles.togglePickerTitle}
                  onPress={() => setShowPantryPicker(!showPantryPicker)}
                >
                  <Ionicons name="add-circle" size={19} color="#16A34A" />
                  <Text style={styles.sectionTitle}>
                    从我的厨房补加配料 / 调料
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.customToggleBtn}
                  onPress={() => setShowCustomForm(!showCustomForm)}
                >
                  <Text style={styles.customToggleText}>
                    {showCustomForm ? '收起临时项' : '+ 手填库外项'}
                  </Text>
                </Pressable>
              </View>

              {showCustomForm && (
                <View style={styles.customFormBox}>
                  <TextInput
                    style={styles.customInput}
                    value={customName}
                    onChangeText={setCustomName}
                    placeholder="配料名称（如：老干妈）"
                    placeholderTextColor="#94A3B8"
                  />
                  <View style={styles.customNumRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.miniLabel}>本次克数(g)</Text>
                      <TextInput
                        style={styles.customInput}
                        value={customGrams}
                        onChangeText={setCustomGrams}
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.miniLabel}>每100g热量(kcal)</Text>
                      <TextInput
                        style={styles.customInput}
                        value={customKcal100}
                        onChangeText={setCustomKcal100}
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.miniLabel}>每100g钠(mg)</Text>
                      <TextInput
                        style={styles.customInput}
                        value={customSodium100}
                        onChangeText={setCustomSodium100}
                        keyboardType="decimal-pad"
                      />
                    </View>
                  </View>
                  <Pressable
                    style={styles.confirmCustomBtn}
                    onPress={handleAddCustomItem}
                  >
                    <Text style={styles.confirmCustomText}>加入此菜配料</Text>
                  </Pressable>
                </View>
              )}

              {showPantryPicker && (
                <>
                  <View style={styles.searchBox}>
                    <Ionicons name="search" size={15} color="#94A3B8" />
                    <TextInput
                      style={styles.searchInput}
                      value={pantrySearch}
                      onChangeText={setPantrySearch}
                      placeholder="搜蚝油、生抽、番茄酱、大米..."
                      placeholderTextColor="#94A3B8"
                    />
                  </View>

                  <SheetHorizontalScroll contentContainerStyle={{ gap: 6 }}>
                    <Pressable
                      style={[
                        styles.catPill,
                        pantryCat === 'all' && styles.catPillActive,
                      ]}
                      onPress={() => setPantryCat('all')}
                    >
                      <Text
                        style={[
                          styles.catPillText,
                          pantryCat === 'all' && { color: '#FFFFFF' },
                        ]}
                      >
                        全部
                      </Text>
                    </Pressable>
                    {(Object.keys(CATEGORY_LABELS) as IngredientCategory[]).map(
                      (c) => {
                        const active = pantryCat === c;
                        return (
                          <Pressable
                            key={c}
                            style={[
                              styles.catPill,
                              active && styles.catPillActive,
                            ]}
                            onPress={() => setPantryCat(c)}
                          >
                            <Text
                              style={[
                                styles.catPillText,
                                active && { color: '#FFFFFF' },
                              ]}
                            >
                              {CATEGORY_LABELS[c]}
                            </Text>
                          </Pressable>
                        );
                      }
                    )}
                  </SheetHorizontalScroll>

                  <View style={styles.pantryGrid}>
                    {filteredPantry.map((ing) => {
                      const alreadyIn = items.some(
                        (x) =>
                          x.ingredientId === ing.id ||
                          x.ingredientName === ing.name
                      );
                      return (
                        <Pressable
                          key={ing.id}
                          style={[
                            styles.pantryAddRow,
                            alreadyIn && styles.pantryAddRowActive,
                          ]}
                          onPress={() => handleAddFromPantry(ing)}
                        >
                          <View style={{ flex: 1 }}>
                            <View style={styles.pantryNameRow}>
                              {ing.isPinned && (
                                <MaterialCommunityIcons
                                  name="pin"
                                  size={12}
                                  color="#15803D"
                                />
                              )}
                              <Text style={styles.pantryItemName}>
                                {ing.name}
                              </Text>
                            </View>
                            <Text style={styles.pantryItemSub}>
                              默认 +{ing.defaultGrams}
                              {ing.unitLabel} · {ing.caloriesPer100}kcal/100
                              {ing.unitLabel} · 钠{ing.sodiumPer100}mg
                            </Text>
                          </View>
                          <View style={styles.plusTag}>
                            <Ionicons name="add" size={16} color="#15803D" />
                            <Text style={styles.plusTagText}>
                              {alreadyIn ? '再加一份' : '补加'}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}
            </View>

            <Pressable style={styles.bottomSaveBtn} onPress={handleSave}>
              <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
              <Text style={styles.bottomSaveText}>保存全部修改</Text>
            </Pressable>
          </SheetScrollView>
        </View>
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
    paddingBottom: 11,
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
  cancelText: {
    fontSize: 15.5,
    color: '#64748B',
  },
  saveText: {
    fontSize: 15.5,
    fontWeight: '700',
    color: '#16A34A',
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 40,
    gap: 13,
  },
  aiBox: {
    backgroundColor: '#F0FDF4',
    borderRadius: 16,
    padding: 13,
    borderWidth: 1,
    borderColor: '#86EFAC',
    gap: 9,
  },
  aiTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  aiTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#14532D',
  },
  aiInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  aiInput: {
    flex: 1,
    minHeight: 44,
    backgroundColor: '#FFFFFF',
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13.5,
    color: '#0F172A',
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  aiApplyBtn: {
    backgroundColor: '#15803D',
    paddingVertical: 10,
    borderRadius: 11,
    alignItems: 'center',
  },
  aiApplyBtnDisabled: {
    backgroundColor: '#E2E8F0',
  },
  rowCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  aiApplyText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  bannerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#DCFCE7',
    padding: 9,
    borderRadius: 9,
  },
  bannerText: {
    flex: 1,
    fontSize: 12.5,
    color: '#14532D',
    fontWeight: '600',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  nameInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  mealSwitchRow: {
    flexDirection: 'row',
    gap: 6,
  },
  mealChip: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  mealChipActive: {
    backgroundColor: '#16A34A',
  },
  mealChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#475569',
  },
  mealChipTextActive: {
    color: '#FFFFFF',
  },
  liveSummaryStrip: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    backgroundColor: '#F0FDF4',
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    gap: 6,
  },
  liveKcal: {
    fontSize: 16,
    fontWeight: '800',
    color: '#15803D',
  },
  liveMacros: {
    fontSize: 11.5,
    color: '#166534',
    fontWeight: '600',
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  emptyHint: {
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
    paddingVertical: 10,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: '#F8FAFC',
    padding: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#F1F5F9',
  },
  itemName: {
    fontSize: 14.5,
    fontWeight: '600',
    color: '#0F172A',
  },
  itemSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
  },
  gramBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  gramInput: {
    minWidth: 46,
    textAlign: 'right',
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    paddingVertical: 2,
  },
  unitLabel: {
    fontSize: 12,
    color: '#64748B',
    marginLeft: 3,
  },
  addHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  togglePickerTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  customToggleBtn: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  customToggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  customFormBox: {
    backgroundColor: '#F8FAFC',
    padding: 11,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  customNumRow: {
    flexDirection: 'row',
    gap: 8,
  },
  miniLabel: {
    fontSize: 10.5,
    color: '#64748B',
    marginBottom: 3,
  },
  customInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 13.5,
    color: '#0F172A',
  },
  confirmCustomBtn: {
    backgroundColor: '#0F172A',
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: 'center',
  },
  confirmCustomText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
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
    fontSize: 13.5,
    color: '#0F172A',
    paddingVertical: 0,
  },
  catPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#F1F5F9',
  },
  catPillActive: {
    backgroundColor: '#0F172A',
  },
  catPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  pantryGrid: {
    gap: 7,
  },
  pantryAddRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 11,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  pantryAddRowActive: {
    borderColor: '#86EFAC',
    backgroundColor: '#F0FDF4',
  },
  pantryNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pantryItemName: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  pantryItemSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
  },
  plusTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  plusTagText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  bottomSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#16A34A',
    paddingVertical: 14,
    borderRadius: 14,
  },
  bottomSaveText: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '800',
  },
});
