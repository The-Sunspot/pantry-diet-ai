import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useAnimatedValue,
  View,
} from 'react-native';
import { AddIngredientModal } from '../components/AddIngredientModal';
import {
  DishEditorModal,
  DishEditorTarget,
} from '../components/DishEditorModal';
import {
  SheetScrollView,
  SwipeableSheetModal,
} from '../components/SwipeableSheetModal';
import { useApp } from '../context/AppContext';
import { TRASH_RETENTION_MS } from '../db/database';
import {
  CATEGORY_LABELS,
  Ingredient,
  IngredientCategory,
  SavedRecipe,
} from '../types/models';

type UndoTarget =
  | { kind: 'ingredient'; id: string; name: string }
  | { kind: 'recipe'; id: string; name: string };

const UNDO_DURATION_MS = 2300;

function formatRemainingTrashTime(deletedAtIso: string): string {
  const deletedMs = new Date(deletedAtIso).getTime();
  const expireMs = deletedMs + TRASH_RETENTION_MS;
  const remainMs = Math.max(0, expireMs - Date.now());
  const totalHours = Math.floor(remainMs / (3600 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days > 0) {
    return `${days}天${hours}小时后自动清除`;
  }
  if (hours > 0) {
    return `${hours}小时后自动清除`;
  }
  const mins = Math.max(1, Math.floor(remainMs / 60000));
  return `${mins}分钟后自动清除`;
}

export function KitchenScreen() {
  const {
    ingredients,
    recipes,
    trashedItems,
    refreshTrash,
    togglePinAction,
    removeIngredientAction,
    removeRecipeAction,
    restoreFromTrashAction,
    hardDeleteFromTrashAction,
    emptyTrashAction,
  } = useApp();

  const [section, setSection] = useState<'ingredients' | 'recipes'>(
    'ingredients'
  );
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<IngredientCategory | 'all'>('all');
  const [modalVisible, setModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<Ingredient | null>(null);
  const [recipeEditorTarget, setRecipeEditorTarget] =
    useState<DishEditorTarget>(null);
  const [trashVisible, setTrashVisible] = useState(false);

  // 顶部瞬时移入回收站轻横幅通知
  const [undoTarget, setUndoTarget] = useState<UndoTarget | null>(null);
  const bannerAnim = useAnimatedValue(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissBanner = () => {
    Animated.timing(bannerAnim, {
      toValue: 0,
      duration: 180,
      useNativeDriver: true,
    }).start(() => {
      setUndoTarget(null);
    });
  };

  const triggerUndoBanner = (target: UndoTarget) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    setUndoTarget(target);
    bannerAnim.setValue(0);
    Animated.spring(bannerAnim, {
      toValue: 1,
      useNativeDriver: true,
      speed: 22,
      bounciness: 4,
    }).start();

    timerRef.current = setTimeout(() => {
      dismissBanner();
    }, UNDO_DURATION_MS);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleSoftDeleteIng = async (ing: Ingredient) => {
    await removeIngredientAction(ing.id);
    triggerUndoBanner({ kind: 'ingredient', id: ing.id, name: ing.name });
  };

  const handleSoftDeleteRec = async (rec: SavedRecipe) => {
    await removeRecipeAction(rec.id);
    triggerUndoBanner({ kind: 'recipe', id: rec.id, name: rec.name });
  };

  const handleRevertDelete = async () => {
    if (!undoTarget) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    const target = undoTarget;
    setUndoTarget(null);
    await restoreFromTrashAction(target.kind, target.id);
  };

  const openTrashSheet = async () => {
    await refreshTrash();
    setTrashVisible(true);
  };

  const filtered = useMemo(() => {
    return ingredients.filter((ing) => {
      if (catFilter !== 'all' && ing.category !== catFilter) return false;
      if (
        search.trim() &&
        !ing.name.toLowerCase().includes(search.trim().toLowerCase()) &&
        !ing.brandOrNote
          .toLowerCase()
          .includes(search.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [ingredients, catFilter, search]);

  return (
    <View style={styles.screen}>
      {/* 顶部即时撤销轻横幅通知 */}
      {undoTarget && (
        <Animated.View
          style={[
            styles.undoBannerWrap,
            {
              opacity: bannerAnim,
              transform: [
                {
                  translateY: bannerAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-28, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Pressable style={styles.undoBanner} onPress={handleRevertDelete}>
            <View style={styles.undoLeft}>
              <Ionicons name="trash-outline" size={16} color="#F8FAFC" />
              <Text style={styles.undoText} numberOfLines={1}>
                已移入回收站「{undoTarget.name}」
              </Text>
            </View>
            <View style={styles.undoBtnPill}>
              <Ionicons name="arrow-undo" size={14} color="#0F172A" />
              <Text style={styles.undoBtnText}>撤销</Text>
            </View>
          </Pressable>
        </Animated.View>
      )}

      {/* 顶部标题、右上角回收站入口与切换 */}
      <View style={styles.topHeader}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.pageTitle}>我的厨房食材库</Text>
            <Text style={styles.pageSub}>
              支持多图批量导入与自动分类去重，删除项在回收站保留 3 天
            </Text>
          </View>

          <Pressable style={styles.trashEntryBtn} onPress={openTrashSheet}>
            <Ionicons
              name="trash-bin-outline"
              size={16}
              color={trashedItems.length > 0 ? '#0F172A' : '#64748B'}
            />
            <Text
              style={[
                styles.trashEntryText,
                trashedItems.length > 0 && {
                  color: '#0F172A',
                  fontWeight: '700',
                },
              ]}
            >
              回收站{trashedItems.length > 0 ? ` (${trashedItems.length})` : ''}
            </Text>
          </Pressable>
        </View>

        <Pressable
          style={styles.heroAddBtn}
          onPress={() => {
            setEditingItem(null);
            setModalVisible(true);
          }}
        >
          <Ionicons name="camera" size={20} color="#FFFFFF" />
          <Text style={styles.heroAddText}>
            多图 + 语音批量导入新食材 / 调料
          </Text>
        </Pressable>

        <View style={styles.segmentWrap}>
          <Pressable
            onPress={() => setSection('ingredients')}
            style={[
              styles.segBtn,
              section === 'ingredients' && styles.segBtnActive,
            ]}
          >
            <Text
              style={[
                styles.segText,
                section === 'ingredients' && styles.segTextActive,
              ]}
            >
              现成食材与调料 ({ingredients.length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setSection('recipes')}
            style={[
              styles.segBtn,
              section === 'recipes' && styles.segBtnActive,
            ]}
          >
            <Text
              style={[
                styles.segText,
                section === 'recipes' && styles.segTextActive,
              ]}
            >
              常用自制菜谱 ({recipes.length})
            </Text>
          </Pressable>
        </View>
      </View>

      {section === 'ingredients' ? (
        <>
          <View style={styles.filterBar}>
            <View style={styles.searchBox}>
              <Ionicons name="search" size={16} color="#94A3B8" />
              <TextInput
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="搜索食材、调料名称或品牌..."
                placeholderTextColor="#94A3B8"
              />
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.catList}
            >
              <Pressable
                onPress={() => setCatFilter('all')}
                style={[
                  styles.catPill,
                  catFilter === 'all' && styles.catPillActive,
                ]}
              >
                <Text
                  style={[
                    styles.catPillText,
                    catFilter === 'all' && styles.catPillTextActive,
                  ]}
                >
                  全部
                </Text>
              </Pressable>
              {(Object.keys(CATEGORY_LABELS) as IngredientCategory[]).map(
                (cat) => (
                  <Pressable
                    key={cat}
                    onPress={() => setCatFilter(cat)}
                    style={[
                      styles.catPill,
                      catFilter === cat && styles.catPillActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.catPillText,
                        catFilter === cat && styles.catPillTextActive,
                      ]}
                    >
                      {CATEGORY_LABELS[cat]}
                    </Text>
                  </Pressable>
                )
              )}
            </ScrollView>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.listContent}
          >
            {filtered.map((ing) => (
              <Pressable
                key={ing.id}
                style={[styles.ingCard, ing.isPinned && styles.ingCardPinned]}
                onPress={() => {
                  setEditingItem(ing);
                  setModalVisible(true);
                }}
              >
                <View style={styles.ingTopRow}>
                  <View style={{ flex: 1 }}>
                    <View style={styles.nameRow}>
                      {ing.isPinned && (
                        <View style={styles.pinnedTag}>
                          <MaterialCommunityIcons
                            name="pin"
                            size={11}
                            color="#15803D"
                          />
                          <Text style={styles.pinnedTagText}>置顶在吃</Text>
                        </View>
                      )}
                      <Text style={styles.ingName}>{ing.name}</Text>
                    </View>
                    <Text style={styles.ingSub}>
                      {CATEGORY_LABELS[ing.category]}
                      {ing.brandOrNote ? ` · ${ing.brandOrNote}` : ''}
                    </Text>
                  </View>

                  <View style={styles.cardActions}>
                    <Pressable
                      onPress={() => togglePinAction(ing.id, !ing.isPinned)}
                      hitSlop={10}
                      style={[
                        styles.pinIconBtn,
                        ing.isPinned && styles.pinIconBtnActive,
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={ing.isPinned ? 'pin' : 'pin-outline'}
                        size={19}
                        color={ing.isPinned ? '#15803D' : '#94A3B8'}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => handleSoftDeleteIng(ing)}
                      hitSlop={10}
                      style={styles.iconBtn}
                    >
                      <Ionicons
                        name="trash-outline"
                        size={18}
                        color="#94A3B8"
                      />
                    </Pressable>
                  </View>
                </View>

                <View style={styles.macroStrip}>
                  <Text style={styles.macroMain}>
                    {ing.caloriesPer100} kcal
                    <Text style={styles.macroPer}> /100{ing.unitLabel}</Text>
                  </Text>
                  <Text style={styles.macroDetail}>
                    蛋白 {ing.proteinPer100}g · 脂肪 {ing.fatPer100}g · 碳水{' '}
                    {ing.carbsPer100}g · 钠 {ing.sodiumPer100}mg
                  </Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </>
      ) : (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.listContent}
        >
          {recipes.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="restaurant-outline" size={40} color="#CBD5E1" />
              <Text style={styles.emptyText}>
                暂无常用菜谱。在「饮食日历」任意自制菜品右上角点书签图标即可一键保存。
              </Text>
            </View>
          ) : (
            recipes.map((rec) => (
              <Pressable
                key={rec.id}
                style={styles.ingCard}
                onPress={() =>
                  setRecipeEditorTarget({
                    mode: 'saved_recipe',
                    recipe: rec,
                  })
                }
              >
                <View style={styles.ingTopRow}>
                  <Text style={styles.ingName}>{rec.name}</Text>
                  <View style={styles.cardActions}>
                    <Ionicons name="create-outline" size={18} color="#15803D" />
                    <Pressable
                      onPress={() => handleSoftDeleteRec(rec)}
                      hitSlop={10}
                    >
                      <Ionicons
                        name="trash-outline"
                        size={18}
                        color="#94A3B8"
                      />
                    </Pressable>
                  </View>
                </View>
                {rec.note ? (
                  <Text style={styles.ingSub}>{rec.note}</Text>
                ) : null}
                <Text style={styles.recipeFormula}>
                  {rec.items
                    .map((i) => `${i.ingredientName} ${i.grams}${i.unitLabel}`)
                    .join(' + ')}
                </Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      )}

      {/* 食材新增/批量导入弹层 */}
      <AddIngredientModal
        visible={modalVisible}
        editingIngredient={editingItem}
        onClose={() => setModalVisible(false)}
      />

      {/* 常用菜谱手动增删改 + AI 语音编辑器 */}
      <DishEditorModal
        target={recipeEditorTarget}
        onClose={() => setRecipeEditorTarget(null)}
      />

      {/* 3 天自动清空回收站弹层（同样支持左右滑与自适应轻拉退出） */}
      <SwipeableSheetModal
        visible={trashVisible}
        onClose={() => setTrashVisible(false)}
        heightPercent={86}
      >
        <View style={styles.trashHeader}>
          <Pressable onPress={() => setTrashVisible(false)} hitSlop={10}>
            <Text style={styles.trashCloseText}>关闭</Text>
          </Pressable>
          <View style={{ alignItems: 'center' }}>
            <Text style={styles.trashTitle}>厨房回收站</Text>
            <Text style={styles.trashSub}>保留 3 天，到期无人处理自动清空</Text>
          </View>
          {trashedItems.length > 0 ? (
            <Pressable
              hitSlop={10}
              onPress={() =>
                Alert.alert(
                  '清空回收站',
                  `确定彻底清除回收站中的 ${trashedItems.length} 项内容吗？`,
                  [
                    { text: '取消', style: 'cancel' },
                    {
                      text: '彻底清空',
                      style: 'destructive',
                      onPress: emptyTrashAction,
                    },
                  ]
                )
              }
            >
              <Text style={styles.emptyTrashText}>清空</Text>
            </Pressable>
          ) : (
            <View style={{ width: 34 }} />
          )}
        </View>

        <SheetScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.trashListContent}
        >
          {trashedItems.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="trash-bin-outline" size={42} color="#CBD5E1" />
              <Text style={styles.emptyText}>
                回收站干干净净。误删的厨房食材和常用菜谱会在这里暂存 3 天。
              </Text>
            </View>
          ) : (
            trashedItems.map((entry) => {
              const id = entry.item.id;
              const isIng = entry.kind === 'ingredient';
              return (
                <View key={`${entry.kind}_${id}`} style={styles.trashCard}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <View style={styles.nameRow}>
                      <View
                        style={[
                          styles.kindBadge,
                          isIng
                            ? { backgroundColor: '#DCFCE7' }
                            : { backgroundColor: '#E0F2FE' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.kindBadgeText,
                            isIng
                              ? { color: '#15803D' }
                              : { color: '#0369A1' },
                          ]}
                        >
                          {isIng ? '食材' : '菜谱'}
                        </Text>
                      </View>
                      <Text style={styles.ingName}>{entry.item.name}</Text>
                    </View>
                    <Text style={styles.expireHint}>
                      {formatRemainingTrashTime(entry.deletedAt)}
                    </Text>
                  </View>

                  <View style={styles.trashActions}>
                    <Pressable
                      style={styles.restoreBtn}
                      onPress={() => restoreFromTrashAction(entry.kind, id)}
                    >
                      <Ionicons name="arrow-undo" size={14} color="#15803D" />
                      <Text style={styles.restoreBtnText}>恢复</Text>
                    </Pressable>
                    <Pressable
                      style={styles.hardDelBtn}
                      onPress={() => hardDeleteFromTrashAction(entry.kind, id)}
                    >
                      <Ionicons
                        name="close-outline"
                        size={18}
                        color="#DC2626"
                      />
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
        </SheetScrollView>
      </SwipeableSheetModal>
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
    zIndex: 50,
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
  undoLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginRight: 10,
  },
  undoText: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 13.5,
    fontWeight: '600',
  },
  undoBtnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#4ADE80',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 9,
  },
  undoBtnText: {
    color: '#0F172A',
    fontSize: 12.5,
    fontWeight: '800',
  },
  topHeader: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  titleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  pageTitle: {
    fontSize: 21,
    fontWeight: '800',
    color: '#0F172A',
  },
  pageSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  trashEntryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  trashEntryText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  heroAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16A34A',
    paddingVertical: 13,
    borderRadius: 14,
  },
  heroAddText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  segmentWrap: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 3,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
    borderRadius: 8,
  },
  segBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  segText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  segTextActive: {
    color: '#0F172A',
    fontWeight: '700',
  },
  filterBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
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
  catList: {
    gap: 8,
  },
  catPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
  },
  catPillActive: {
    backgroundColor: '#0F172A',
  },
  catPillText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: '#475569',
  },
  catPillTextActive: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  scroll: {
    flex: 1,
  },
  listContent: {
    padding: 15,
    paddingBottom: 32,
    gap: 10,
  },
  ingCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  ingCardPinned: {
    borderColor: '#BBF7D0',
  },
  ingTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  pinnedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  pinnedTagText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#15803D',
  },
  ingName: {
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  ingSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pinIconBtn: {
    padding: 5,
    borderRadius: 8,
    backgroundColor: '#F8FAFC',
  },
  pinIconBtnActive: {
    backgroundColor: '#DCFCE7',
  },
  iconBtn: {
    padding: 4,
  },
  macroStrip: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
    gap: 6,
  },
  macroMain: {
    fontSize: 14,
    fontWeight: '800',
    color: '#15803D',
  },
  macroPer: {
    fontSize: 11,
    fontWeight: '500',
    color: '#64748B',
  },
  macroDetail: {
    fontSize: 11.5,
    color: '#475569',
  },
  recipeFormula: {
    fontSize: 13,
    color: '#334155',
    lineHeight: 19,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyText: {
    fontSize: 13.5,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 20,
  },
  // Trash Sheet
  trashHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 12,
    paddingTop: 4,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  trashCloseText: {
    fontSize: 15.5,
    color: '#64748B',
  },
  trashTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  trashSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 1,
  },
  emptyTrashText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#DC2626',
  },
  trashListContent: {
    padding: 15,
    paddingBottom: 36,
    gap: 10,
  },
  trashCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 13,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  kindBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  kindBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  expireHint: {
    fontSize: 12,
    color: '#94A3B8',
  },
  trashActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  restoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  restoreBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  hardDelBtn: {
    padding: 6,
    backgroundColor: '#FEE2E2',
    borderRadius: 8,
  },
});
