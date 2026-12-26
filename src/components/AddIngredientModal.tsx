import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useApp } from '../context/AppContext';
import { recognizeIngredientsBatchFromMediaAsync } from '../services/aiService';
import {
  BatchIngredientReviewItem,
  CATEGORY_LABELS,
  Ingredient,
  IngredientCategory,
  IngredientSourceType,
} from '../types/models';
import {
  SheetHorizontalScroll,
  SheetScrollView,
  SwipeableSheetModal,
} from './SwipeableSheetModal';
import { VoiceRecordButton } from './VoiceRecordButton';

interface AddIngredientModalProps {
  visible: boolean;
  editingIngredient?: Ingredient | null;
  onClose: () => void;
}

const CATEGORIES: IngredientCategory[] = [
  'staple',
  'protein',
  'veg_fruit',
  'seasoning',
  'snack_drink',
  'other',
];

async function compressImageForVision(
  asset: ImagePicker.ImagePickerAsset
): Promise<{ uri: string; base64: string } | null> {
  try {
    const ctx = ImageManipulator.manipulate(asset.uri);
    if (asset.width && asset.width > 1120) {
      ctx.resize({ width: 1120 });
    }
    const rendered = await ctx.renderAsync();
    const saved = await rendered.saveAsync({
      compress: 0.62,
      format: SaveFormat.JPEG,
      base64: true,
    });
    if (saved.base64) {
      return { uri: saved.uri, base64: saved.base64 };
    }
  } catch {
    // fallback if manipulator fails
    if (asset.base64) {
      return { uri: asset.uri, base64: asset.base64 };
    }
  }
  return null;
}

export function AddIngredientModal({
  visible,
  editingIngredient,
  onClose,
}: AddIngredientModalProps) {
  const {
    ingredients,
    providers,
    routing,
    upsertIngredientAction,
    saveIngredientsBatchAction,
    refreshUsageSummary,
  } = useApp();

  const [mode, setMode] = useState<'ai_batch' | 'manual_single'>('ai_batch');

  // Batch / Multi-image AI state
  const [photos, setPhotos] = useState<{ uri: string; base64: string }[]>([]);
  const [compressing, setCompressing] = useState(false);
  const [voiceHint, setVoiceHint] = useState('');
  const [recognizing, setRecognizing] = useState(false);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const [reviewItems, setReviewItems] = useState<BatchIngredientReviewItem[]>(
    []
  );

  // Single / Manual form fields
  const [name, setName] = useState('');
  const [brandOrNote, setBrandOrNote] = useState('');
  const [category, setCategory] = useState<IngredientCategory>('staple');
  const [unitLabel, setUnitLabel] = useState<'g' | 'ml'>('g');
  const [defaultGrams, setDefaultGrams] = useState('100');
  const [caloriesPer100, setCaloriesPer100] = useState('');
  const [proteinPer100, setProteinPer100] = useState('');
  const [fatPer100, setFatPer100] = useState('');
  const [carbsPer100, setCarbsPer100] = useState('');
  const [sodiumPer100, setSodiumPer100] = useState('');
  const [sourceType, setSourceType] = useState<IngredientSourceType>('manual');
  const [isPinned, setIsPinned] = useState(true);

  const [prevOpenSig, setPrevOpenSig] = useState('');
  const openSig = visible ? `open_${editingIngredient?.id || 'new'}` : 'closed';
  if (openSig !== prevOpenSig) {
    setPrevOpenSig(openSig);
    if (visible) {
      setPhotos([]);
      setVoiceHint('');
      setBatchSummary(null);
      setReviewItems([]);

      if (editingIngredient) {
        setMode('manual_single');
        setName(editingIngredient.name);
        setBrandOrNote(editingIngredient.brandOrNote);
        setCategory(editingIngredient.category);
        setUnitLabel(editingIngredient.unitLabel);
        setDefaultGrams(String(editingIngredient.defaultGrams));
        setCaloriesPer100(String(editingIngredient.caloriesPer100));
        setProteinPer100(String(editingIngredient.proteinPer100));
        setFatPer100(String(editingIngredient.fatPer100));
        setCarbsPer100(String(editingIngredient.carbsPer100));
        setSodiumPer100(String(editingIngredient.sodiumPer100));
        setSourceType(editingIngredient.sourceType);
        setIsPinned(editingIngredient.isPinned);
      } else {
        setMode('ai_batch');
        setName('');
        setBrandOrNote('');
        setCategory('staple');
        setUnitLabel('g');
        setDefaultGrams('100');
        setCaloriesPer100('');
        setProteinPer100('');
        setFatPer100('');
        setCarbsPer100('');
        setSodiumPer100('');
        setSourceType('manual');
        setIsPinned(true);
      }
    }
  }

  const handlePickImages = async (useCamera: boolean) => {
    try {
      if (useCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相机权限', '请在系统设置中允许访问相机');
          return;
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相册权限', '请在系统设置中允许访问相册');
          return;
        }
      }

      const result = useCamera
        ? await ImagePicker.launchCameraAsync({
            mediaTypes: ['images'],
            quality: 0.7,
          })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsMultipleSelection: true,
            selectionLimit: 8,
            quality: 0.7,
          });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        setCompressing(true);
        const compressedList: { uri: string; base64: string }[] = [];
        for (const asset of result.assets) {
          const item = await compressImageForVision(asset);
          if (item) compressedList.push(item);
        }
        setPhotos((prev) => [...prev, ...compressedList].slice(0, 8));
        setCompressing(false);
      }
    } catch (err: any) {
      setCompressing(false);
      Alert.alert('图片读取失败', err?.message || '请重试');
    }
  };

  const hasMediaOrHint = photos.length > 0 || voiceHint.trim().length > 0;
  const extractBtnDisabled = recognizing || compressing || !hasMediaOrHint;

  const runBatchAIRecognition = async (explicitHint?: string) => {
    const hintToUse = explicitHint !== undefined ? explicitHint : voiceHint;
    if (photos.length === 0 && !hintToUse.trim()) return;

    setRecognizing(true);
    setBatchSummary(null);
    try {
      const res = await recognizeIngredientsBatchFromMediaAsync({
        imagesBase64: photos.map((p) => p.base64),
        voiceOrTextHint: hintToUse,
        existingIngredients: ingredients,
        providers,
        routing,
      });

      if (editingIngredient && res.items.length > 0) {
        // 编辑单品模式下直接回填表单
        const first = res.items[0];
        setName(first.name);
        setBrandOrNote(first.brandOrNote);
        setCategory(first.category);
        setUnitLabel(first.unitLabel);
        setDefaultGrams(String(first.defaultGrams));
        setCaloriesPer100(String(first.caloriesPer100));
        setProteinPer100(String(first.proteinPer100));
        setFatPer100(String(first.fatPer100));
        setCarbsPer100(String(first.carbsPer100));
        setSodiumPer100(String(first.sodiumPer100));
        setSourceType(first.sourceType);
        setBatchSummary(first.conversionNote || res.summaryNote || '已更新营养数据');
      } else {
        setReviewItems(res.items);
        setBatchSummary(
          res.summaryNote ||
            `已识别并去重提取 ${res.items.length} 项食材，请核对后一键入库`
        );
      }
      refreshUsageSummary();
    } catch (err: any) {
      Alert.alert(
        'AI 识别失败',
        err?.message || '请检查「AI 与设置」中的 API Key 与识图模型'
      );
    } finally {
      setRecognizing(false);
    }
  };

  const updateReviewField = (
    draftId: string,
    patch: Partial<BatchIngredientReviewItem>
  ) => {
    setReviewItems((prev) =>
      prev.map((it) => (it.draftId === draftId ? { ...it, ...patch } : it))
    );
  };

  const handleConfirmBatchImport = async () => {
    const chosen = reviewItems.filter(
      (it) => it.selected && it.name.trim().length > 0
    );
    if (chosen.length === 0) {
      Alert.alert('请至少勾选一项要入库的食材');
      return;
    }

    await saveIngredientsBatchAction(
      chosen.map((it) => ({
        id: it.existingDuplicateId || undefined,
        name: it.name.trim(),
        brandOrNote: it.brandOrNote.trim(),
        category: it.category,
        unitLabel: it.unitLabel,
        defaultGrams: Math.max(1, Number(it.defaultGrams) || 100),
        caloriesPer100: Math.max(0, Number(it.caloriesPer100) || 0),
        proteinPer100: Math.max(0, Number(it.proteinPer100) || 0),
        fatPer100: Math.max(0, Number(it.fatPer100) || 0),
        carbsPer100: Math.max(0, Number(it.carbsPer100) || 0),
        sodiumPer100: Math.max(0, Number(it.sodiumPer100) || 0),
        sourceType: it.sourceType,
        isPinned: it.isPinned,
        usageCount: 0,
        imageUri: photos.length === 1 ? photos[0].uri : null,
      }))
    );
    onClose();
  };

  const handleSaveManualSingle = async () => {
    if (!name.trim()) {
      Alert.alert('请填写食材名称');
      return;
    }
    await upsertIngredientAction({
      id: editingIngredient?.id,
      createdAt: editingIngredient?.createdAt,
      name: name.trim(),
      brandOrNote: brandOrNote.trim(),
      category,
      unitLabel,
      defaultGrams: Math.max(1, Number(defaultGrams) || 100),
      caloriesPer100: Math.max(0, Number(caloriesPer100) || 0),
      proteinPer100: Math.max(0, Number(proteinPer100) || 0),
      fatPer100: Math.max(0, Number(fatPer100) || 0),
      carbsPer100: Math.max(0, Number(carbsPer100) || 0),
      sodiumPer100: Math.max(0, Number(sodiumPer100) || 0),
      sourceType,
      isPinned,
      usageCount: editingIngredient?.usageCount ?? 0,
      imageUri: photos[0]?.uri ?? editingIngredient?.imageUri ?? null,
    });
    onClose();
  };

  const selectedCount = reviewItems.filter((i) => i.selected).length;

  return (
    <SwipeableSheetModal visible={visible} onClose={onClose} heightPercent={93}>
      <View style={styles.header}>
        <Pressable onPress={onClose} hitSlop={12}>
          <Text style={styles.cancelText}>关闭</Text>
        </Pressable>
        <Text style={styles.headerTitle}>
          {editingIngredient ? '编辑厨房食材' : '食材智能入库'}
        </Text>
        {mode === 'manual_single' ? (
          <Pressable onPress={handleSaveManualSingle} hitSlop={12}>
            <Text style={styles.saveText}>保存</Text>
          </Pressable>
        ) : selectedCount > 0 ? (
          <Pressable onPress={handleConfirmBatchImport} hitSlop={12}>
            <Text style={styles.saveText}>入库({selectedCount})</Text>
          </Pressable>
        ) : (
          <View style={{ width: 38 }} />
        )}
      </View>

      {!editingIngredient && (
        <View style={styles.modeBar}>
          <Pressable
            style={[
              styles.modeTab,
              mode === 'ai_batch' && styles.modeTabActive,
            ]}
            onPress={() => setMode('ai_batch')}
          >
            <Ionicons
              name="sparkles"
              size={15}
              color={mode === 'ai_batch' ? '#15803D' : '#64748B'}
            />
            <Text
              style={[
                styles.modeTabText,
                mode === 'ai_batch' && styles.modeTabTextActive,
              ]}
            >
              多图 + 语音批量识别与集中审核
            </Text>
          </Pressable>
          <Pressable
            style={[
              styles.modeTab,
              mode === 'manual_single' && styles.modeTabActive,
            ]}
            onPress={() => setMode('manual_single')}
          >
            <Ionicons
              name="create-outline"
              size={15}
              color={mode === 'manual_single' ? '#15803D' : '#64748B'}
            />
            <Text
              style={[
                styles.modeTabText,
                mode === 'manual_single' && styles.modeTabTextActive,
              ]}
            >
              手动单品录入
            </Text>
          </Pressable>
        </View>
      )}

      <SheetScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* ==================== 模式 A：多图 + 自然语言批量导入 & 集中 Review ==================== */}
        {mode === 'ai_batch' && !editingIngredient && (
          <>
            <View style={styles.aiCard}>
              <View style={styles.aiHeaderRow}>
                <Ionicons name="layers" size={18} color="#16A34A" />
                <Text style={styles.aiTitle}>
                  支持一图多物、多图正反面配对与自动去重
                </Text>
              </View>
              <Text style={styles.aiSub}>
                可一次从相册选多张采购照片（或连拍正面+营养成分表），再语音或打字补充说明。AI 会自动过滤杂物、配对正反面去重、分类并把千焦 kJ 折算为大卡 kcal。
              </Text>

              <View style={styles.photoRow}>
                <Pressable
                  style={styles.cameraBtn}
                  onPress={() => handlePickImages(true)}
                >
                  <Ionicons name="camera" size={20} color="#15803D" />
                  <Text style={styles.cameraBtnText}>拍照添加</Text>
                </Pressable>
                <Pressable
                  style={styles.cameraBtn}
                  onPress={() => handlePickImages(false)}
                >
                  <Ionicons name="images" size={20} color="#15803D" />
                  <Text style={styles.cameraBtnText}>
                    相册多选 ({photos.length}/8)
                  </Text>
                </Pressable>
              </View>

              {compressing && (
                <View style={styles.inlineStatus}>
                  <ActivityIndicator size="small" color="#16A34A" />
                  <Text style={styles.inlineStatusText}>
                    正在极速压缩优化图片尺寸...
                  </Text>
                </View>
              )}

              {photos.length > 0 && (
                <SheetHorizontalScroll
                  contentContainerStyle={styles.previewList}
                >
                  {photos.map((p, idx) => (
                    <View key={idx} style={styles.previewWrap}>
                      <Image source={{ uri: p.uri }} style={styles.previewImg} />
                      <View style={styles.imgIdxTag}>
                        <Text style={styles.imgIdxText}>{idx + 1}</Text>
                      </View>
                      <Pressable
                        style={styles.removePhotoBtn}
                        onPress={() =>
                          setPhotos((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Ionicons
                          name="close-circle"
                          size={20}
                          color="#DC2626"
                        />
                      </Pressable>
                    </View>
                  ))}
                </SheetHorizontalScroll>
              )}

              <View style={styles.voiceRow}>
                <TextInput
                  style={styles.hintInput}
                  value={voiceHint}
                  onChangeText={setVoiceHint}
                  multiline
                  placeholder="自然语言描述（可语音）：例如“新买了这袋五常大米、海天生抽，还有桌上的西红柿、鸡蛋和鸡胸肉”"
                  placeholderTextColor="#9CA3AF"
                />
                <VoiceRecordButton
                  compact
                  onTranscribed={(txt) => {
                    const merged = voiceHint ? `${voiceHint}，${txt}` : txt;
                    setVoiceHint(merged);
                    if (photos.length > 0) {
                      runBatchAIRecognition(merged);
                    }
                  }}
                />
              </View>

              <Pressable
                style={[
                  styles.recognizeBtn,
                  !hasMediaOrHint &&
                    !recognizing &&
                    styles.recognizeBtnInactive,
                  recognizing && { opacity: 0.75 },
                ]}
                onPress={() => runBatchAIRecognition()}
                disabled={extractBtnDisabled}
              >
                {recognizing ? (
                  <View style={styles.btnInner}>
                    <ActivityIndicator size="small" color="#FFFFFF" />
                    <Text style={styles.recognizeBtnText}>
                      AI 正在识别多图、分类去重并换算热量...
                    </Text>
                  </View>
                ) : (
                  <View style={styles.btnInner}>
                    <Ionicons
                      name="scan"
                      size={18}
                      color={hasMediaOrHint ? '#FFFFFF' : '#94A3B8'}
                    />
                    <Text
                      style={[
                        styles.recognizeBtnText,
                        !hasMediaOrHint && styles.recognizeBtnTextInactive,
                      ]}
                    >
                      {hasMediaOrHint
                        ? 'AI 一键识别、自动分类与去重'
                        : '请先添加图片或语音描述后提取'}
                    </Text>
                  </View>
                )}
              </Pressable>
            </View>

            {/* 集中 Review 审核列表 */}
            {batchSummary && (
              <View style={styles.summaryBanner}>
                <Ionicons name="checkmark-circle" size={17} color="#15803D" />
                <Text style={styles.summaryBannerText}>{batchSummary}</Text>
              </View>
            )}

            {reviewItems.length > 0 && (
              <View style={styles.reviewSection}>
                <View style={styles.reviewTopBar}>
                  <Text style={styles.reviewHeading}>
                    集中审核清单（已选 {selectedCount} / {reviewItems.length} 项）
                  </Text>
                  <Pressable
                    onPress={() => {
                      const allSelected = selectedCount === reviewItems.length;
                      setReviewItems((prev) =>
                        prev.map((it) => ({ ...it, selected: !allSelected }))
                      );
                    }}
                  >
                    <Text style={styles.selectAllText}>
                      {selectedCount === reviewItems.length ? '取消全选' : '全选'}
                    </Text>
                  </Pressable>
                </View>

                {reviewItems.map((item) => (
                  <View
                    key={item.draftId}
                    style={[
                      styles.reviewCard,
                      !item.selected && styles.reviewCardUnselected,
                    ]}
                  >
                    <View style={styles.reviewCardHeader}>
                      <Pressable
                        onPress={() =>
                          updateReviewField(item.draftId, {
                            selected: !item.selected,
                          })
                        }
                        hitSlop={8}
                      >
                        <Ionicons
                          name={item.selected ? 'checkbox' : 'square-outline'}
                          size={22}
                          color={item.selected ? '#16A34A' : '#94A3B8'}
                        />
                      </Pressable>

                      <TextInput
                        style={styles.reviewNameInput}
                        value={item.name}
                        onChangeText={(txt) =>
                          updateReviewField(item.draftId, { name: txt })
                        }
                      />

                      <Pressable
                        onPress={() =>
                          updateReviewField(item.draftId, {
                            isPinned: !item.isPinned,
                          })
                        }
                        style={[
                          styles.miniPinBtn,
                          item.isPinned && styles.miniPinBtnActive,
                        ]}
                      >
                        <MaterialCommunityIcons
                          name={item.isPinned ? 'pin' : 'pin-outline'}
                          size={16}
                          color={item.isPinned ? '#15803D' : '#94A3B8'}
                        />
                      </Pressable>
                    </View>

                    {/* 查重与 kJ 换算提示标签 */}
                    <View style={styles.badgeWrap}>
                      <View
                        style={[
                          styles.sourcePill,
                          item.sourceType === 'label_scan'
                            ? { backgroundColor: '#DCFCE7' }
                            : { backgroundColor: '#E0F2FE' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.sourcePillText,
                            item.sourceType === 'label_scan'
                              ? { color: '#15803D' }
                              : { color: '#0369A1' },
                          ]}
                        >
                          {item.sourceType === 'label_scan'
                            ? '营养表识图'
                            : '公开标准营养值'}
                        </Text>
                      </View>

                      {item.existingDuplicateName && (
                        <Pressable
                          style={styles.dupPill}
                          onPress={() =>
                            updateReviewField(item.draftId, {
                              existingDuplicateId: item.existingDuplicateId
                                ? null
                                : ingredients.find(
                                    (x) =>
                                      x.name === item.existingDuplicateName
                                  )?.id || null,
                            })
                          }
                        >
                          <Text style={styles.dupPillText}>
                            {item.existingDuplicateId
                              ? `库内已有「${item.existingDuplicateName}」· 默认覆盖更新(点此改新建)`
                              : `将作为新条目独立入库`}
                          </Text>
                        </Pressable>
                      )}
                    </View>

                    {item.conversionNote ? (
                      <Text style={styles.convHint}>{item.conversionNote}</Text>
                    ) : null}

                    {/* 分类快捷切换 */}
                    <SheetHorizontalScroll
                      contentContainerStyle={styles.miniCatRow}
                    >
                      {CATEGORIES.map((cat) => {
                        const active = item.category === cat;
                        return (
                          <Pressable
                            key={cat}
                            style={[
                              styles.miniCatChip,
                              active && styles.miniCatChipActive,
                            ]}
                            onPress={() =>
                              updateReviewField(item.draftId, { category: cat })
                            }
                          >
                            <Text
                              style={[
                                styles.miniCatText,
                                active && styles.miniCatTextActive,
                              ]}
                            >
                              {CATEGORY_LABELS[cat]}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </SheetHorizontalScroll>

                    {/* 每100g/ml 核心营养素快速微调行 */}
                    <View style={styles.macroEditGrid}>
                      <MacroMiniInput
                        label={`热量kcal`}
                        value={item.caloriesPer100}
                        onChange={(v) =>
                          updateReviewField(item.draftId, {
                            caloriesPer100: v,
                          })
                        }
                      />
                      <MacroMiniInput
                        label="蛋白g"
                        value={item.proteinPer100}
                        onChange={(v) =>
                          updateReviewField(item.draftId, { proteinPer100: v })
                        }
                      />
                      <MacroMiniInput
                        label="脂肪g"
                        value={item.fatPer100}
                        onChange={(v) =>
                          updateReviewField(item.draftId, { fatPer100: v })
                        }
                      />
                      <MacroMiniInput
                        label="碳水g"
                        value={item.carbsPer100}
                        onChange={(v) =>
                          updateReviewField(item.draftId, { carbsPer100: v })
                        }
                      />
                      <MacroMiniInput
                        label="钠mg"
                        value={item.sodiumPer100}
                        onChange={(v) =>
                          updateReviewField(item.draftId, { sodiumPer100: v })
                        }
                      />
                    </View>
                  </View>
                ))}

                <Pressable
                  style={[
                    styles.batchConfirmBtn,
                    selectedCount === 0 && { opacity: 0.45 },
                  ]}
                  disabled={selectedCount === 0}
                  onPress={handleConfirmBatchImport}
                >
                  <Ionicons
                    name="checkmark-done-circle"
                    size={21}
                    color="#FFFFFF"
                  />
                  <Text style={styles.batchConfirmText}>
                    确认批量入库（共 {selectedCount} 项食材）
                  </Text>
                </Pressable>
              </View>
            )}
          </>
        )}

        {/* ==================== 模式 B：编辑现有单品或手动单品录入 ==================== */}
        {(mode === 'manual_single' || Boolean(editingIngredient)) && (
          <>
            {editingIngredient && (
              <View style={styles.aiCard}>
                <Text style={styles.aiTitle}>拍新包装营养表更新此食材</Text>
                <View style={styles.photoRow}>
                  <Pressable
                    style={styles.cameraBtn}
                    onPress={() => handlePickImages(true)}
                  >
                    <Ionicons name="camera" size={20} color="#15803D" />
                    <Text style={styles.cameraBtnText}>拍照更新</Text>
                  </Pressable>
                  <Pressable
                    style={styles.cameraBtn}
                    onPress={() => handlePickImages(false)}
                  >
                    <Ionicons name="images-outline" size={20} color="#15803D" />
                    <Text style={styles.cameraBtnText}>相册选图</Text>
                  </Pressable>
                </View>
                {photos.length > 0 && (
                  <Pressable
                    style={styles.recognizeBtn}
                    onPress={() => runBatchAIRecognition()}
                    disabled={recognizing}
                  >
                    {recognizing ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.recognizeBtnText}>
                        AI 提取新图片营养成分
                      </Text>
                    )}
                  </Pressable>
                )}
                {batchSummary && (
                  <Text style={styles.convHint}>{batchSummary}</Text>
                )}
              </View>
            )}

            <View style={styles.formCard}>
              <Text style={styles.sectionTitle}>基本信息</Text>
              <Text style={styles.fieldLabel}>食材名称 *</Text>
              <TextInput
                style={styles.input}
                value={name}
                onChangeText={setName}
                placeholder="例如：五常大米 / 海天生抽 / 西红柿"
                placeholderTextColor="#9CA3AF"
              />

              <Text style={styles.fieldLabel}>备注 / 品牌</Text>
              <TextInput
                style={styles.input}
                value={brandOrNote}
                onChangeText={setBrandOrNote}
                placeholder="例如：山姆 5kg 装 / 0脂低钠款"
                placeholderTextColor="#9CA3AF"
              />

              <Text style={styles.fieldLabel}>食材分类</Text>
              <View style={styles.chipWrap}>
                {CATEGORIES.map((cat) => {
                  const active = category === cat;
                  return (
                    <Pressable
                      key={cat}
                      onPress={() => setCategory(cat)}
                      style={[styles.chip, active && styles.chipActive]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          active && styles.chipTextActive,
                        ]}
                      >
                        {CATEGORY_LABELS[cat]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.twoCol}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>计量单位</Text>
                  <View style={styles.segmentRow}>
                    {(['g', 'ml'] as const).map((u) => (
                      <Pressable
                        key={u}
                        style={[
                          styles.segmentBtn,
                          unitLabel === u && styles.segmentBtnActive,
                        ]}
                        onPress={() => setUnitLabel(u)}
                      >
                        <Text
                          style={[
                            styles.segmentText,
                            unitLabel === u && styles.segmentTextActive,
                          ]}
                        >
                          克/毫升 ({u})
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>
                    每次默认用量 ({unitLabel})
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={defaultGrams}
                    onChangeText={setDefaultGrams}
                    keyboardType="decimal-pad"
                    placeholder="100"
                  />
                </View>
              </View>

              <View style={styles.pinSwitchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.pinTitle}>
                    图钉置顶为「最近在吃 / 常用」
                  </Text>
                  <Text style={styles.pinSub}>
                    开启后排在食材库最上方，点一下即记
                  </Text>
                </View>
                <Switch
                  value={isPinned}
                  onValueChange={setIsPinned}
                  trackColor={{ false: '#D1D5DB', true: '#22C55E' }}
                />
              </View>
            </View>

            <View style={styles.formCard}>
              <Text style={styles.sectionTitle}>
                每 100{unitLabel} 营养成分（热量单位：大卡 kcal）
              </Text>

              <View style={styles.twoCol}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>热量 (kcal)</Text>
                  <TextInput
                    style={styles.input}
                    value={caloriesPer100}
                    onChangeText={setCaloriesPer100}
                    keyboardType="decimal-pad"
                    placeholder="0"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>钠含量 (mg)</Text>
                  <TextInput
                    style={styles.input}
                    value={sodiumPer100}
                    onChangeText={setSodiumPer100}
                    keyboardType="decimal-pad"
                    placeholder="0"
                  />
                </View>
              </View>

              <View style={styles.threeCol}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>蛋白质 (g)</Text>
                  <TextInput
                    style={styles.input}
                    value={proteinPer100}
                    onChangeText={setProteinPer100}
                    keyboardType="decimal-pad"
                    placeholder="0"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>脂肪 (g)</Text>
                  <TextInput
                    style={styles.input}
                    value={fatPer100}
                    onChangeText={setFatPer100}
                    keyboardType="decimal-pad"
                    placeholder="0"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>碳水 (g)</Text>
                  <TextInput
                    style={styles.input}
                    value={carbsPer100}
                    onChangeText={setCarbsPer100}
                    keyboardType="decimal-pad"
                    placeholder="0"
                  />
                </View>
              </View>

              <Pressable
                style={styles.batchConfirmBtn}
                onPress={handleSaveManualSingle}
              >
                <Text style={styles.batchConfirmText}>保存食材</Text>
              </Pressable>
            </View>
          </>
        )}
      </SheetScrollView>
    </SwipeableSheetModal>
  );
}

function MacroMiniInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (num: number) => void;
}) {
  const [prevVal, setPrevVal] = useState(value);
  const [text, setText] = useState(String(value));
  if (value !== prevVal) {
    setPrevVal(value);
    setText(String(value));
  }

  return (
    <View style={styles.macroMiniCell}>
      <Text style={styles.macroMiniLabel}>{label}</Text>
      <TextInput
        style={styles.macroMiniInput}
        value={text}
        keyboardType="decimal-pad"
        onChangeText={(t) => {
          setText(t);
          const n = Number(t);
          if (Number.isFinite(n) && n >= 0) {
            onChange(n);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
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
  modeBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
  },
  modeTabActive: {
    backgroundColor: '#DCFCE7',
  },
  modeTabText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  modeTabTextActive: {
    color: '#15803D',
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 42,
    gap: 13,
  },
  aiCard: {
    backgroundColor: '#F0FDF4',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 10,
  },
  aiHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  aiTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#14532D',
  },
  aiSub: {
    fontSize: 12.5,
    color: '#166534',
    lineHeight: 18,
  },
  photoRow: {
    flexDirection: 'row',
    gap: 10,
  },
  cameraBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  cameraBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#15803D',
  },
  inlineStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineStatusText: {
    fontSize: 12,
    color: '#15803D',
  },
  previewList: {
    gap: 10,
    paddingVertical: 4,
  },
  previewWrap: {
    position: 'relative',
  },
  previewImg: {
    width: 74,
    height: 74,
    borderRadius: 10,
    backgroundColor: '#E2E8F0',
  },
  imgIdxTag: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  imgIdxText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  removePhotoBtn: {
    position: 'absolute',
    top: -6,
    right: -6,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  hintInput: {
    flex: 1,
    minHeight: 48,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: '#0F172A',
    borderWidth: 1,
    borderColor: '#DCFCE7',
  },
  recognizeBtn: {
    backgroundColor: '#15803D',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  recognizeBtnInactive: {
    backgroundColor: '#E2E8F0',
  },
  btnInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  recognizeBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  recognizeBtnTextInactive: {
    color: '#94A3B8',
    fontWeight: '600',
  },
  summaryBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#DCFCE7',
    padding: 11,
    borderRadius: 12,
  },
  summaryBannerText: {
    flex: 1,
    fontSize: 12.5,
    color: '#14532D',
    fontWeight: '600',
  },
  reviewSection: {
    gap: 10,
  },
  reviewTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  reviewHeading: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  selectAllText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#16A34A',
  },
  reviewCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    padding: 13,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 8,
  },
  reviewCardUnselected: {
    opacity: 0.55,
    borderColor: '#E2E8F0',
  },
  reviewCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reviewNameInput: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#CBD5E1',
    paddingVertical: 2,
  },
  miniPinBtn: {
    padding: 5,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  miniPinBtnActive: {
    backgroundColor: '#DCFCE7',
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  sourcePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  sourcePillText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  dupPill: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  dupPillText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#B45309',
  },
  convHint: {
    fontSize: 11.5,
    color: '#15803D',
    fontWeight: '500',
  },
  miniCatRow: {
    gap: 6,
    paddingVertical: 2,
  },
  miniCatChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#F1F5F9',
  },
  miniCatChipActive: {
    backgroundColor: '#0F172A',
  },
  miniCatText: {
    fontSize: 11.5,
    color: '#475569',
    fontWeight: '500',
  },
  miniCatTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  macroEditGrid: {
    flexDirection: 'row',
    gap: 6,
  },
  macroMiniCell: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderRadius: 8,
    padding: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  macroMiniLabel: {
    fontSize: 10,
    color: '#64748B',
    fontWeight: '600',
    marginBottom: 2,
  },
  macroMiniInput: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
    paddingVertical: 0,
  },
  batchConfirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#16A34A',
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 4,
  },
  batchConfirmText: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '800',
  },
  formCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    gap: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 2,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 4,
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: '#0F172A',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 18,
    backgroundColor: '#F1F5F9',
  },
  chipActive: {
    backgroundColor: '#16A34A',
  },
  chipText: {
    fontSize: 13,
    color: '#475569',
    fontWeight: '500',
  },
  chipTextActive: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10,
  },
  threeCol: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 3,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
  },
  segmentBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  segmentText: {
    fontSize: 12.5,
    color: '#64748B',
  },
  segmentTextActive: {
    color: '#0F172A',
    fontWeight: '700',
  },
  pinSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
  },
  pinTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  pinSub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
});
