import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useAnimatedValue,
  View,
} from 'react-native';
import { AddMealModal } from '../components/AddMealModal';
import { VoiceRecordButton } from '../components/VoiceRecordButton';
import { useApp } from '../context/AppContext';
import { QuickMemoItem } from '../types/models';
import {
  formatDateKey,
  formatFriendlyDate,
  parseDateKey,
} from '../utils/nutrition';

interface MemoScreenProps {
  onNavigateToDaily?: () => void;
}

export function MemoScreen({ onNavigateToDaily }: MemoScreenProps) {
  const {
    selectedDate,
    setSelectedDate,
    dayMemos,
    addQuickMemoAction,
    editQuickMemoAction,
    markMemosConvertedAction,
    removeQuickMemoAction,
  } = useApp();

  const [draftText, setDraftText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  // 一键汇总弹窗状态
  const [compileModalVisible, setCompileModalVisible] = useState(false);
  const [compilePrefillText, setCompilePrefillText] = useState('');
  const [compilingMemoIds, setCompilingMemoIds] = useState<string[]>([]);

  // 删除备忘后的 2.5s 顶部可撤销横幅
  const [deletedMemo, setDeletedMemo] = useState<QuickMemoItem | null>(null);
  const undoAnim = useAnimatedValue(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const todayKey = formatDateKey(new Date());
  const isToday = selectedDate === todayKey;

  const unconvertedMemos = useMemo(
    () => dayMemos.filter((m) => !m.isConverted),
    [dayMemos]
  );

  const shiftDay = (delta: number) => {
    const d = parseDateKey(selectedDate);
    d.setDate(d.getDate() + delta);
    setSelectedDate(formatDateKey(d));
  };

  const handleAddTypedMemo = async () => {
    const trimmed = draftText.trim();
    if (!trimmed) return;
    setDraftText('');
    await addQuickMemoAction(trimmed);
  };

  const handleVoiceMemo = async (transcribed: string) => {
    const trimmed = transcribed.trim();
    if (!trimmed) return;
    await addQuickMemoAction(trimmed);
  };

  const startEdit = (item: QuickMemoItem) => {
    setEditingId(item.id);
    setEditingText(item.content);
  };

  const saveEdit = async (id: string) => {
    const trimmed = editingText.trim();
    if (trimmed) {
      await editQuickMemoAction(id, trimmed);
    }
    setEditingId(null);
    setEditingText('');
  };

  const handleDeleteMemo = async (item: QuickMemoItem) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    await removeQuickMemoAction(item.id);
    setDeletedMemo(item);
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
      }).start(() => setDeletedMemo(null));
    }, 2600);
  };

  const openOneTapCompile = () => {
    const targetList =
      unconvertedMemos.length > 0 ? unconvertedMemos : dayMemos;
    if (targetList.length === 0) return;

    const compiledLines = targetList
      .map((m) => `[${m.timeLabel} 记录] ${m.content}`)
      .join('\n');
    const promptHeader =
      '以下是我今天白天随手记下的饮食备忘，请按记录时间和语义自动归类到早餐、午餐、晚餐或加餐，并匹配我的厨房食材库计算营养：\n';

    setCompilePrefillText(`${promptHeader}${compiledLines}`);
    setCompilingMemoIds(targetList.map((m) => m.id));
    setCompileModalVisible(true);
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* 顶部撤销删除通知 */}
      {deletedMemo && (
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
              const snap = deletedMemo;
              setDeletedMemo(null);
              await addQuickMemoAction(snap.content);
            }}
          >
            <Text style={styles.undoText} numberOfLines={1}>
              已删除备忘「{deletedMemo.content}」
            </Text>
            <View style={styles.undoBtnPill}>
              <Ionicons name="arrow-undo" size={13} color="#0F172A" />
              <Text style={styles.undoBtnText}>撤销</Text>
            </View>
          </Pressable>
        </Animated.View>
      )}

      {/* 顶部日期切换栏 */}
      <View style={styles.topBar}>
        <View style={styles.dateRow}>
          <Pressable onPress={() => shiftDay(-1)} style={styles.navBtn}>
            <Ionicons name="chevron-back" size={20} color="#334155" />
          </Pressable>
          <View style={styles.dateCenter}>
            <Text style={styles.pageTitle}>
              随手备忘 · {formatFriendlyDate(selectedDate)}
            </Text>
            <Text style={styles.pageSub}>
              白天一句话随手记，晚上点底部一键整理成全天菜谱与热量
            </Text>
          </View>
          <Pressable onPress={() => shiftDay(1)} style={styles.navBtn}>
            <Ionicons name="chevron-forward" size={20} color="#334155" />
          </Pressable>
        </View>

        {!isToday && (
          <Pressable
            style={styles.backTodayChip}
            onPress={() => setSelectedDate(todayKey)}
          >
            <Ionicons name="today-outline" size={13} color="#15803D" />
            <Text style={styles.backTodayChipText}>回到今天</Text>
          </Pressable>
        )}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* 极速录入卡片（语音说完即存一条，或打字分块存入） */}
        <View style={styles.inputCard}>
          <VoiceRecordButton
            label="按住或点击说话 · 说完自动存为一条备忘"
            onTranscribed={handleVoiceMemo}
          />

          <View style={styles.typeRow}>
            <TextInput
              style={styles.memoInput}
              value={draftText}
              onChangeText={setDraftText}
              multiline
              placeholder="也可以随手打字，例如：中午 110g 我的米 + 西红柿炒蛋放了 15g 蚝油..."
              placeholderTextColor="#94A3B8"
            />
            <Pressable
              style={[
                styles.sendBtn,
                !draftText.trim() && styles.sendBtnDisabled,
              ]}
              disabled={!draftText.trim()}
              onPress={handleAddTypedMemo}
            >
              <Ionicons
                name="add"
                size={20}
                color={draftText.trim() ? '#FFFFFF' : '#94A3B8'}
              />
              <Text
                style={[
                  styles.sendBtnText,
                  !draftText.trim() && { color: '#94A3B8' },
                ]}
              >
                记一条
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 分条分块备忘清单 */}
        {dayMemos.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="document-text-outline" size={40} color="#CBD5E1" />
            <Text style={styles.emptyTitle}>当日还没有随手备忘</Text>
            <Text style={styles.emptyDesc}>
              吃饭或加餐时不用急着算克数，随口录一句“下午喝了杯美式、吃了两块饼干”，晚上再一键交给 AI 汇总成全天饮食记录。
            </Text>
          </View>
        ) : (
          <View style={styles.listHeaderRow}>
            <Text style={styles.listSectionTitle}>
              共 {dayMemos.length} 条记录（待整理 {unconvertedMemos.length} 条）
            </Text>
            {onNavigateToDaily &&
              dayMemos.length > 0 &&
              unconvertedMemos.length === 0 && (
                <Pressable
                  style={styles.jumpDailyLink}
                  onPress={onNavigateToDaily}
                >
                  <Text style={styles.jumpDailyText}>查看今日饮食看板</Text>
                  <Ionicons name="arrow-forward" size={13} color="#15803D" />
                </Pressable>
              )}
          </View>
        )}

        {dayMemos.map((item) => {
          const isEditing = editingId === item.id;
          return (
            <View
              key={item.id}
              style={[
                styles.memoBlock,
                item.isConverted && styles.memoBlockConverted,
              ]}
            >
              <View style={styles.memoBlockHeader}>
                <View style={styles.timeTag}>
                  <Ionicons name="time-outline" size={12} color="#475569" />
                  <Text style={styles.timeTagText}>{item.timeLabel}</Text>
                </View>

                <View style={styles.memoBlockActions}>
                  <Pressable
                    style={[
                      styles.statusChip,
                      item.isConverted
                        ? styles.statusChipDone
                        : styles.statusChipPending,
                    ]}
                    onPress={() =>
                      markMemosConvertedAction([item.id], !item.isConverted)
                    }
                  >
                    <Ionicons
                      name={
                        item.isConverted
                          ? 'checkmark-circle'
                          : 'ellipse-outline'
                      }
                      size={13}
                      color={item.isConverted ? '#64748B' : '#15803D'}
                    />
                    <Text
                      style={[
                        styles.statusChipText,
                        item.isConverted
                          ? { color: '#64748B' }
                          : { color: '#15803D' },
                      ]}
                    >
                      {item.isConverted ? '已整理入账' : '待整理'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => startEdit(item)}
                    hitSlop={8}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="create-outline" size={17} color="#64748B" />
                  </Pressable>

                  <Pressable
                    onPress={() => handleDeleteMemo(item)}
                    hitSlop={8}
                    style={styles.iconBtn}
                  >
                    <Ionicons name="trash-outline" size={17} color="#94A3B8" />
                  </Pressable>
                </View>
              </View>

              {isEditing ? (
                <View style={styles.editWrap}>
                  <TextInput
                    style={styles.editInput}
                    value={editingText}
                    onChangeText={setEditingText}
                    multiline
                    autoFocus
                  />
                  <View style={styles.editBtnRow}>
                    <Pressable
                      style={styles.cancelEditBtn}
                      onPress={() => setEditingId(null)}
                    >
                      <Text style={styles.cancelEditText}>取消</Text>
                    </Pressable>
                    <Pressable
                      style={styles.saveEditBtn}
                      onPress={() => saveEdit(item.id)}
                    >
                      <Text style={styles.saveEditText}>保存修改</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Pressable onPress={() => startEdit(item)}>
                  <Text
                    style={[
                      styles.memoContentText,
                      item.isConverted && styles.memoContentConverted,
                    ]}
                  >
                    {item.content}
                  </Text>
                </Pressable>
              )}
            </View>
          );
        })}
      </ScrollView>

      {/* 底部一键 AI 整理全天备忘悬浮栏 */}
      {dayMemos.length > 0 && (
        <View style={styles.bottomDock}>
          <Pressable
            style={[
              styles.compileBtn,
              unconvertedMemos.length === 0 && styles.compileBtnSecondary,
            ]}
            onPress={openOneTapCompile}
          >
            <Ionicons name="sparkles" size={19} color="#FFFFFF" />
            <Text style={styles.compileBtnText}>
              {unconvertedMemos.length > 0
                ? `一键将 ${unconvertedMemos.length} 条待整理备忘汇总为今日饮食`
                : `重新将今日全部 ${dayMemos.length} 条备忘汇总记餐`}
            </Text>
          </Pressable>
        </View>
      )}

      {/* 复用随心记弹窗，自动带入备忘文本并发起分餐解析，确认后自动标记已整理 */}
      <AddMealModal
        visible={compileModalVisible}
        initialTab="voice_ai"
        initialPrefillText={compilePrefillText}
        autoRunOnOpen={true}
        onConfirmedSuccess={async () => {
          if (compilingMemoIds.length > 0) {
            await markMemosConvertedAction(compilingMemoIds, true);
          }
        }}
        onClose={() => setCompileModalVisible(false)}
      />
    </KeyboardAvoidingView>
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
    elevation: 6,
  },
  undoText: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
    marginRight: 8,
  },
  undoBtnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#4ADE80',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  undoBtnText: {
    color: '#0F172A',
    fontSize: 12,
    fontWeight: '800',
  },
  topBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
    gap: 8,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navBtn: {
    padding: 6,
  },
  dateCenter: {
    flex: 1,
    alignItems: 'center',
  },
  pageTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  pageSub: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
  },
  backTodayChip: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  backTodayChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 15,
    paddingBottom: 96,
    gap: 12,
  },
  inputCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  typeRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 8,
  },
  memoInput: {
    flex: 1,
    minHeight: 58,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0F172A',
    textAlignVertical: 'top',
  },
  sendBtn: {
    backgroundColor: '#0F172A',
    borderRadius: 12,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  sendBtnDisabled: {
    backgroundColor: '#E2E8F0',
  },
  sendBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    color: '#334155',
  },
  emptyDesc: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 19,
  },
  listHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  listSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  jumpDailyLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  jumpDailyText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#15803D',
  },
  memoBlock: {
    backgroundColor: '#FFFFFF',
    borderRadius: 15,
    padding: 13,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 8,
  },
  memoBlockConverted: {
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  memoBlockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  timeTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
  },
  timeTagText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  memoBlockActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 8,
  },
  statusChipPending: {
    backgroundColor: '#DCFCE7',
  },
  statusChipDone: {
    backgroundColor: '#E2E8F0',
  },
  statusChipText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  iconBtn: {
    padding: 2,
  },
  memoContentText: {
    fontSize: 14.5,
    color: '#0F172A',
    lineHeight: 21,
  },
  memoContentConverted: {
    color: '#64748B',
  },
  editWrap: {
    gap: 8,
  },
  editInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    padding: 10,
    fontSize: 14,
    color: '#0F172A',
    minHeight: 54,
    textAlignVertical: 'top',
  },
  editBtnRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  cancelEditBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
  },
  cancelEditText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748B',
  },
  saveEditBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#16A34A',
  },
  saveEditText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  bottomDock: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 12,
  },
  compileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16A34A',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    shadowColor: '#16A34A',
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  compileBtnSecondary: {
    backgroundColor: '#0F172A',
    shadowColor: '#0F172A',
  },
  compileBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
});
