import { Ionicons } from '@expo/vector-icons';
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useApp } from '../context/AppContext';
import { chatWithDietAdvisorAsync } from '../services/aiService';
import { ChatMessage, DishGroup, TaskModelBinding } from '../types/models';
import {
  buildDayMarkdown,
  buildDishMarkdown,
  buildMealMarkdown,
  generateId,
} from '../utils/nutrition';
import { SimpleMarkdownText } from './SimpleMarkdownText';
import { SheetScrollView, SwipeableSheetModal } from './SwipeableSheetModal';
import { VoiceRecordButton } from './VoiceRecordButton';

export function AIAdvisorModal() {
  const {
    activeAdvisorScope,
    closeAdvisor,
    dayGroups,
    goals,
    ingredients,
    providers,
    routing,
    applyDayMutationsAction,
    restoreDaySnapshotAction,
    refreshUsageSummary,
  } = useApp();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [showContextPreview, setShowContextPreview] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [activeBinding, setActiveBinding] = useState<TaskModelBinding>(
    routing.deepAnalysis
  );
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const [prevScope, setPrevScope] = useState(activeAdvisorScope);
  if (activeAdvisorScope !== prevScope) {
    setPrevScope(activeAdvisorScope);
    if (activeAdvisorScope) {
      setMessages([]);
      setInput('');
      setShowContextPreview(false);
      setShowModelPicker(false);
      setActiveBinding(routing.deepAnalysis);
    }
  }

  // 动态实时上下文（当 AI 在对话中修改了当天饮食后，后续追问自动读取最新克数）
  const liveContextMarkdown = activeAdvisorScope
    ? activeAdvisorScope.type === 'dish'
      ? (() => {
          const found = dayGroups.find(
            (g) => g.id === activeAdvisorScope.dishGroupId
          );
          return found
            ? buildDishMarkdown(found)
            : activeAdvisorScope.contextMarkdown;
        })()
      : activeAdvisorScope.type === 'meal' && activeAdvisorScope.mealType
      ? buildMealMarkdown(
          activeAdvisorScope.date,
          activeAdvisorScope.mealType,
          dayGroups
        )
      : buildDayMarkdown(activeAdvisorScope.date, dayGroups, goals)
    : '';

  const quickPrompts =
    activeAdvisorScope?.type === 'dish'
      ? [
          '我这道菜的营养和调料配比均衡吗？',
          '对比经典食谱做法有什么区别？怎么优化更低卡好吃？',
          '这道菜少记了 15 克蚝油，帮我直接加上去',
        ]
      : activeAdvisorScope?.type === 'meal'
      ? [
          '我这顿饭的蛋白质、碳水、脂肪和钠均衡吗？',
          '点评一下这顿饭里的菜谱做法，油盐酱料有没有优化空间？',
          '吃完这顿后，今天接下来那顿建议吃什么互补？',
        ]
      : [
          '复盘一下这一天的总热量、三大营养素比例和钠摄入量',
          '今天哪道菜的热量或钠占比最高？食谱怎么改更好？',
          '结合我厨房里现有的食材，给我搭配下一顿的减脂食谱',
        ];

  const sendQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || loading || !activeAdvisorScope) return;

    const userMsg: ChatMessage = {
      id: generateId('msg'),
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setLoading(true);

    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);

    try {
      const snapshotBefore: DishGroup[] = JSON.parse(JSON.stringify(dayGroups));

      const { reply, modelUsed, mutations } = await chatWithDietAdvisorAsync({
        scope: {
          ...activeAdvisorScope,
          contextMarkdown: liveContextMarkdown,
        },
        history: messages,
        userQuestion: trimmed,
        dayGroups,
        pantryIngredients: ingredients,
        providers,
        routing,
        overrideBinding: activeBinding,
      });

      let appliedChanges: string[] | undefined;
      if (mutations && mutations.length > 0) {
        await applyDayMutationsAction(activeAdvisorScope.date, mutations);
        appliedChanges = mutations.map((m) => m.description);
      }

      const assistantMsg: ChatMessage = {
        id: generateId('msg'),
        role: 'assistant',
        content: reply,
        modelUsed,
        appliedChanges,
        undoSnapshot: appliedChanges ? snapshotBefore : undefined,
        undone: false,
        createdAt: new Date().toISOString(),
      };
      setMessages([...nextHistory, assistantMsg]);
      refreshUsageSummary();
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
    } catch (err: any) {
      Alert.alert(
        'AI 分析请求失败',
        err?.message || '请前往设置检查 API Key 与模型'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleUndoChatMutation = async (msg: ChatMessage) => {
    if (!activeAdvisorScope || !msg.undoSnapshot || msg.undone) return;
    await restoreDaySnapshotAction(activeAdvisorScope.date, msg.undoSnapshot);
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, undone: true } : m))
    );
  };

  const currentProvider =
    providers.find((p) => p.id === activeBinding.providerId) || providers[0];

  return (
    <SwipeableSheetModal
      visible={Boolean(activeAdvisorScope)}
      onClose={closeAdvisor}
      heightPercent={91}
    >
      {activeAdvisorScope && (
        <View style={styles.container}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerTitle}>AI 营养与食谱顾问</Text>
              <Pressable
                style={styles.modelSwitchChip}
                onPress={() => setShowModelPicker(!showModelPicker)}
              >
                <Ionicons
                  name="hardware-chip-outline"
                  size={13}
                  color="#15803D"
                />
                <Text style={styles.modelSwitchText} numberOfLines={1}>
                  {currentProvider?.name.split(' ')[0]} · {activeBinding.model}
                </Text>
                <Ionicons
                  name={showModelPicker ? 'chevron-up' : 'chevron-down'}
                  size={13}
                  color="#15803D"
                />
              </Pressable>
            </View>
            <Pressable onPress={closeAdvisor} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color="#475569" />
            </Pressable>
          </View>

          {showModelPicker && (
            <View style={styles.modelDrawer}>
              <Text style={styles.modelDrawerTitle}>
                切换本次对话使用的精选模型：
              </Text>
              <ScrollView style={{ maxHeight: 165 }} bounces={false}>
                {providers.map((prov) =>
                  prov.models.map((m) => {
                    const selected =
                      activeBinding.providerId === prov.id &&
                      activeBinding.model === m;
                    return (
                      <Pressable
                        key={`${prov.id}:${m}`}
                        style={[
                          styles.modelOption,
                          selected && styles.modelOptionSelected,
                        ]}
                        onPress={() => {
                          setActiveBinding({ providerId: prov.id, model: m });
                          setShowModelPicker(false);
                        }}
                      >
                        <Text
                          style={[
                            styles.modelOptionText,
                            selected && styles.modelOptionTextSelected,
                          ]}
                        >
                          [{prov.name.split(' ')[0]}] {m}
                        </Text>
                        {selected && (
                          <Ionicons
                            name="checkmark"
                            size={16}
                            color="#16A34A"
                          />
                        )}
                      </Pressable>
                    );
                  })
                )}
              </ScrollView>
            </View>
          )}

          <Pressable
            style={styles.contextBar}
            onPress={() => setShowContextPreview(!showContextPreview)}
          >
            <Ionicons name="attach" size={16} color="#0369A1" />
            <Text style={styles.contextTitle} numberOfLines={1}>
              已挂载记录：{activeAdvisorScope.title}
            </Text>
            <Text style={styles.contextToggleText}>
              {showContextPreview ? '收起明细' : '查看明细'}
            </Text>
          </Pressable>

          {showContextPreview && (
            <View style={styles.contextPreviewBox}>
              <ScrollView style={{ maxHeight: 130 }} bounces={false}>
                <Text style={styles.contextPreviewText}>
                  {liveContextMarkdown}
                </Text>
              </ScrollView>
            </View>
          )}

          <SheetScrollView
            ref={scrollRef}
            style={styles.chatArea}
            contentContainerStyle={styles.chatContent}
            keyboardShouldPersistTaps="handled"
          >
            {messages.length === 0 && (
              <View style={styles.welcomeCard}>
                <Text style={styles.welcomeTitle}>
                  可提问营养与食谱建议，也可直接语音让我改记录
                </Text>
                <Text style={styles.welcomeSub}>
                  例如直接按下方麦克风说：“帮我把午餐的米改成 80 克”、“这道菜少记了 15 克蚝油帮我加上”，我会直接帮你更新到饮食日历中。
                </Text>
                <View style={styles.promptList}>
                  {quickPrompts.map((q, idx) => (
                    <Pressable
                      key={idx}
                      style={styles.promptPill}
                      onPress={() => sendQuestion(q)}
                    >
                      <Ionicons
                        name="chatbubble-ellipses-outline"
                        size={15}
                        color="#15803D"
                      />
                      <Text style={styles.promptPillText}>{q}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <View
                  key={msg.id}
                  style={[
                    styles.bubbleWrap,
                    isUser ? styles.bubbleWrapUser : styles.bubbleWrapAI,
                  ]}
                >
                  <View
                    style={[
                      styles.bubble,
                      isUser ? styles.bubbleUser : styles.bubbleAI,
                    ]}
                  >
                    {isUser ? (
                      <Text
                        style={[styles.bubbleText, styles.bubbleTextUser]}
                        selectable
                      >
                        {msg.content}
                      </Text>
                    ) : (
                      <SimpleMarkdownText
                        content={msg.content}
                        textColor="#0F172A"
                      />
                    )}

                    {msg.appliedChanges && msg.appliedChanges.length > 0 && (
                      <View style={styles.mutationCard}>
                        <View style={styles.mutationHeader}>
                          <Text style={styles.mutationTitle}>
                            {msg.undone
                              ? '已撤销本次记录修改'
                              : `已自动更新 ${msg.appliedChanges.length} 项记录`}
                          </Text>
                          {!msg.undone && msg.undoSnapshot && (
                            <Pressable
                              style={styles.undoChip}
                              onPress={() => handleUndoChatMutation(msg)}
                            >
                              <Ionicons
                                name="arrow-undo"
                                size={12}
                                color="#15803D"
                              />
                              <Text style={styles.undoChipText}>撤销修改</Text>
                            </Pressable>
                          )}
                        </View>
                        {msg.appliedChanges.map((desc, i) => (
                          <Text
                            key={i}
                            style={[
                              styles.mutationLine,
                              msg.undone && {
                                textDecorationLine: 'line-through',
                                color: '#94A3B8',
                              },
                            ]}
                          >
                            · {desc}
                          </Text>
                        ))}
                      </View>
                    )}

                    {msg.modelUsed && (
                      <Text style={styles.modelFootnote}>{msg.modelUsed}</Text>
                    )}
                  </View>
                </View>
              );
            })}

            {loading && (
              <View style={[styles.bubbleWrap, styles.bubbleWrapAI]}>
                <View
                  style={[styles.bubble, styles.bubbleAI, styles.loadingRow]}
                >
                  <ActivityIndicator size="small" color="#16A34A" />
                  <Text style={styles.loadingText}>正在思考与处理指令...</Text>
                </View>
              </View>
            )}
          </SheetScrollView>

          <View style={styles.inputBar}>
            <VoiceRecordButton
              compact
              onTranscribed={(txt) => {
                sendQuestion(txt);
              }}
            />
            <TextInput
              style={styles.chatInput}
              value={input}
              onChangeText={setInput}
              placeholder="提问营养食谱，或语音说“帮我补加15克蚝油”..."
              placeholderTextColor="#94A3B8"
              multiline
            />
            <Pressable
              style={[
                styles.sendBtn,
                (!input.trim() || loading) && { opacity: 0.45 },
              ]}
              disabled={!input.trim() || loading}
              onPress={() => sendQuestion(input)}
            >
              <Ionicons name="send" size={18} color="#FFFFFF" />
            </Pressable>
          </View>
        </View>
      )}
    </SwipeableSheetModal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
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
  modelSwitchChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    marginTop: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 10,
  },
  modelSwitchText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#15803D',
    maxWidth: 240,
  },
  closeBtn: {
    padding: 6,
    backgroundColor: '#F1F5F9',
    borderRadius: 18,
  },
  modelDrawer: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  modelDrawerTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
    marginBottom: 6,
  },
  modelOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  modelOptionSelected: {
    backgroundColor: '#F0FDF4',
  },
  modelOptionText: {
    fontSize: 13,
    color: '#334155',
  },
  modelOptionTextSelected: {
    color: '#15803D',
    fontWeight: '700',
  },
  contextBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  contextTitle: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: '#0369A1',
  },
  contextToggleText: {
    fontSize: 12,
    color: '#0284C7',
    fontWeight: '600',
  },
  contextPreviewBox: {
    backgroundColor: '#F0F9FF',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#BAE6FD',
  },
  contextPreviewText: {
    fontSize: 11.5,
    color: '#0C4A6E',
    lineHeight: 17,
  },
  chatArea: {
    flex: 1,
  },
  chatContent: {
    padding: 15,
    paddingBottom: 24,
    gap: 12,
  },
  welcomeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 10,
  },
  welcomeTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  welcomeSub: {
    fontSize: 13,
    color: '#475569',
    lineHeight: 19,
  },
  promptList: {
    gap: 8,
    marginTop: 4,
  },
  promptPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  promptPillText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: '#14532D',
  },
  bubbleWrap: {
    flexDirection: 'row',
  },
  bubbleWrapUser: {
    justifyContent: 'flex-end',
  },
  bubbleWrapAI: {
    justifyContent: 'flex-start',
  },
  bubble: {
    maxWidth: '88%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  bubbleUser: {
    backgroundColor: '#16A34A',
    borderBottomRightRadius: 4,
  },
  bubbleAI: {
    backgroundColor: '#FFFFFF',
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  bubbleText: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  bubbleTextUser: {
    color: '#FFFFFF',
  },
  bubbleTextAI: {
    color: '#0F172A',
  },
  mutationCard: {
    marginTop: 9,
    backgroundColor: '#F0FDF4',
    borderRadius: 10,
    padding: 9,
    borderWidth: 1,
    borderColor: '#86EFAC',
    gap: 4,
  },
  mutationHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  mutationTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#15803D',
  },
  undoChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  undoChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
  },
  mutationLine: {
    fontSize: 12,
    color: '#14532D',
    fontWeight: '600',
  },
  modelFootnote: {
    fontSize: 10.5,
    color: '#94A3B8',
    marginTop: 6,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 13.5,
    color: '#64748B',
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    paddingBottom: Platform.OS === 'ios' ? 26 : 12,
    backgroundColor: '#FFFFFF',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
  },
  chatInput: {
    flex: 1,
    maxHeight: 100,
    minHeight: 44,
    backgroundColor: '#F1F5F9',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 14.5,
    color: '#0F172A',
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
