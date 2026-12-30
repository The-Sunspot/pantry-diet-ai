import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import {
  appendChatMessage,
  createChatSession,
  deleteChatSession,
  listChatMessages,
  renameChatSession,
} from '../db/database';
import { runUnifiedAgentTurnAsync } from '../services/aiHarness';
import {
  AIChatSession,
  ChatMessage,
  TaskModelBinding,
} from '../types/models';
import { formatFriendlyDate } from '../utils/nutrition';
import { SimpleMarkdownText } from './SimpleMarkdownText';
import {
  SheetHorizontalScroll,
  SheetScrollView,
  SwipeableSheetModal,
} from './SwipeableSheetModal';
import { VoiceRecordButton } from './VoiceRecordButton';

export function AIAdvisorModal() {
  const {
    activeAdvisorScope,
    closeAdvisor,
    selectedDate,
    setSelectedDate,
    setActiveTab,
    goals,
    providers,
    routing,
    chatSessions,
    refreshChatSessions,
    refreshAll,
    refreshUsageSummary,
  } = useApp();

  const [currentSession, setCurrentSession] = useState<AIChatSession | null>(
    null
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState('正在思考...');

  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(
    null
  );
  const [renameText, setRenameText] = useState('');

  const [showModelPicker, setShowModelPicker] = useState(false);
  const [activeBinding, setActiveBinding] = useState<TaskModelBinding>(
    routing.deepAnalysis
  );
  const [launchTicket, setLaunchTicket] = useState(0);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  const [prevScope, setPrevScope] = useState(activeAdvisorScope);
  if (activeAdvisorScope !== prevScope) {
    setPrevScope(activeAdvisorScope);
    if (activeAdvisorScope) {
      setShowHistoryDrawer(false);
      setShowModelPicker(false);
      setRenamingSessionId(null);
      setActiveBinding(routing.deepAnalysis);
      setLaunchTicket((t) => t + 1);
    }
  }

  const activeGoalsSummary = `热量 ${goals.dailyCalories} kcal | 蛋白质 ${goals.dailyProtein}g | 碳水 ${goals.dailyCarbs}g | 脂肪 ${goals.dailyFat}g | 控钠 ${goals.dailySodium}mg`;

  const executeSend = async (params: {
    session: AIChatSession;
    baseHistory: ChatMessage[];
    questionText: string;
    contextNote?: string;
    binding: TaskModelBinding;
  }) => {
    const trimmed = params.questionText.trim();
    if (!trimmed) return;

    setLoading(true);
    setProgressText('正在理解问题并调度工具...');
    setInput('');

    try {
      const savedUserMsg = await appendChatMessage(params.session.id, {
        role: 'user',
        content: trimmed,
      });
      const updatedWithUser = [...params.baseHistory, savedUserMsg];
      setMessages(updatedWithUser);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);

      const agentRes = await runUnifiedAgentTurnAsync({
        sessionId: params.session.id,
        history: params.baseHistory,
        userMessage: trimmed,
        selectedDate,
        activeGoalsSummary,
        optionalContextNote: params.contextNote,
        providers,
        routing,
        overrideBinding: params.binding,
        onProgress: (txt) => setProgressText(txt),
      });

      const savedAssistantMsg = await appendChatMessage(params.session.id, {
        role: 'assistant',
        content: agentRes.reply,
        modelUsed: agentRes.modelUsed,
        toolCalls:
          agentRes.toolCalls.length > 0 ? agentRes.toolCalls : undefined,
      });

      setMessages([...updatedWithUser, savedAssistantMsg]);

      const latestSessions = await refreshChatSessions();
      const refreshedCur = latestSessions.find(
        (s) => s.id === params.session.id
      );
      if (refreshedCur) {
        setCurrentSession(refreshedCur);
      }

      if (agentRes.didMutateAppState) {
        await refreshAll();
      } else {
        await refreshUsageSummary();
      }

      if (agentRes.navigationAction) {
        if (agentRes.navigationAction.date) {
          setSelectedDate(agentRes.navigationAction.date);
        }
        if (agentRes.navigationAction.tab) {
          setActiveTab(agentRes.navigationAction.tab);
        }
      }

      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
    } catch (err: any) {
      Alert.alert(
        'AI 助手请求失败',
        err?.message || '请前往设置检查 API Key 与模型配置'
      );
    } finally {
      setLoading(false);
    }
  };

  // 打开弹窗时初始化/恢复会话，并在带有一键复盘 Prompt 时自动发起提问
  useEffect(() => {
    if (!activeAdvisorScope || launchTicket === 0) return;

    let cancelled = false;
    (async () => {
      const sessions = await refreshChatSessions();
      if (cancelled) return;

      const forceNew = Boolean(
        activeAdvisorScope.startNewSession ||
          activeAdvisorScope.autoSendInitialPrompt
      );

      let targetSession: AIChatSession;
      let loadedMsgs: ChatMessage[] = [];

      if (!forceNew && sessions.length > 0) {
        targetSession = sessions[0];
        loadedMsgs = await listChatMessages(targetSession.id);
      } else {
        targetSession = await createChatSession(
          activeAdvisorScope.title || '新对话'
        );
        await refreshChatSessions();
      }

      if (cancelled) return;
      setCurrentSession(targetSession);
      setMessages(loadedMsgs);

      if (
        activeAdvisorScope.autoSendInitialPrompt &&
        activeAdvisorScope.initialPrompt
      ) {
        await executeSend({
          session: targetSession,
          baseHistory: loadedMsgs,
          questionText: activeAdvisorScope.initialPrompt,
          contextNote: activeAdvisorScope.contextMarkdown,
          binding: routing.deepAnalysis,
        });
      } else if (activeAdvisorScope.initialPrompt) {
        setInput(activeAdvisorScope.initialPrompt);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchTicket]);

  const handleStartNewSession = async () => {
    if (loading) return;
    const created = await createChatSession('新对话');
    await refreshChatSessions();
    setCurrentSession(created);
    setMessages([]);
    setInput('');
    setShowHistoryDrawer(false);
  };

  const handleSelectSession = async (sess: AIChatSession) => {
    if (loading) return;
    const msgs = await listChatMessages(sess.id);
    setCurrentSession(sess);
    setMessages(msgs);
    setShowHistoryDrawer(false);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 60);
  };

  const handleDeleteSession = async (sess: AIChatSession) => {
    await deleteChatSession(sess.id);
    const remaining = await refreshChatSessions();
    if (currentSession?.id === sess.id) {
      if (remaining.length > 0) {
        const next = remaining[0];
        setCurrentSession(next);
        setMessages(await listChatMessages(next.id));
      } else {
        const fresh = await createChatSession('新对话');
        await refreshChatSessions();
        setCurrentSession(fresh);
        setMessages([]);
      }
    }
  };

  const handleSaveRename = async (sessionId: string) => {
    if (renameText.trim()) {
      await renameChatSession(sessionId, renameText.trim());
      const list = await refreshChatSessions();
      if (currentSession?.id === sessionId) {
        const found = list.find((s) => s.id === sessionId);
        if (found) setCurrentSession(found);
      }
    }
    setRenamingSessionId(null);
    setRenameText('');
  };

  const handleSendInput = async (explicitText?: string) => {
    const q = (explicitText !== undefined ? explicitText : input).trim();
    if (!q || loading) return;
    let sess = currentSession;
    if (!sess) {
      sess = await createChatSession('新对话');
      await refreshChatSessions();
      setCurrentSession(sess);
    }
    await executeSend({
      session: sess,
      baseHistory: messages,
      questionText: q,
      contextNote:
        messages.length === 0 ? activeAdvisorScope?.contextMarkdown : undefined,
      binding: activeBinding,
    });
  };

  const quickActionChips = useMemo(
    () => [
      {
        label: '✨ 复盘今日',
        prompt: `请查询并复盘我 ${selectedDate}（${formatFriendlyDate(selectedDate)}）全天的饮食热量、蛋白质/碳水/脂肪比例与钠摄入量，指出哪道菜可以优化，并给下一餐提建议。`,
      },
      {
        label: '📅 复盘本周',
        prompt: `请查询我最近 7 天的饮食记录与体重趋势，复盘本周的日均热量缺口、蛋白质达标率、高钠风险天以及整体减脂节奏。`,
      },
      {
        label: '📊 复盘本月',
        prompt: `请查询我最近 30 天的饮食与体重体脂数据，做一次月度减脂总结，分析真实代谢趋势与平台期突破建议。`,
      },
      {
        label: '🔄 对比昨日会话',
        prompt: `请检索并阅读我们昨天的历史对话，再对比昨天与今天 (${selectedDate}) 的饮食记录有哪些改进或变化。`,
      },
      {
        label: '🍳 厨房配菜推荐',
        prompt: `请查看我厨房现有的食材与调料库，以及今天 (${selectedDate}) 剩余的热量与碳水额度，给我搭配下一顿好做又控卡的具体菜谱与克数。`,
      },
    ],
    [selectedDate]
  );

  const filteredSessions = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return chatSessions;
    return chatSessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.previewText.toLowerCase().includes(q)
    );
  }, [chatSessions, historySearch]);

  const currentProvider =
    providers.find((p) => p.id === activeBinding.providerId) || providers[0];

  return (
    <SwipeableSheetModal
      visible={Boolean(activeAdvisorScope)}
      onClose={closeAdvisor}
      heightPercent={93}
    >
      {activeAdvisorScope && (
        <View style={styles.container}>
          {/* ==================== 顶部统一聊天中心导航栏 ==================== */}
          <View style={styles.header}>
            <Pressable
              style={[
                styles.historyToggleBtn,
                showHistoryDrawer && styles.historyToggleBtnActive,
              ]}
              onPress={() => {
                setShowHistoryDrawer(!showHistoryDrawer);
                setShowModelPicker(false);
              }}
            >
              <Ionicons
                name="chatbubbles-outline"
                size={16}
                color={showHistoryDrawer ? '#FFFFFF' : '#0F172A'}
              />
              <Text
                style={[
                  styles.historyToggleText,
                  showHistoryDrawer && { color: '#FFFFFF' },
                ]}
              >
                历史({chatSessions.length})
              </Text>
            </Pressable>

            <View style={styles.headerCenter}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {currentSession?.title || 'AI 营养与全能管家'}
              </Text>
              <Pressable
                style={styles.modelSwitchChip}
                onPress={() => {
                  setShowModelPicker(!showModelPicker);
                  setShowHistoryDrawer(false);
                }}
              >
                <Ionicons
                  name="hardware-chip-outline"
                  size={12}
                  color="#15803D"
                />
                <Text style={styles.modelSwitchText} numberOfLines={1}>
                  {currentProvider?.name.split(' ')[0]} ·{' '}
                  {activeBinding.model.split('/').pop()}
                </Text>
                <Ionicons
                  name={showModelPicker ? 'chevron-up' : 'chevron-down'}
                  size={12}
                  color="#15803D"
                />
              </Pressable>
            </View>

            <View style={styles.headerRight}>
              <Pressable
                style={styles.newChatBtn}
                onPress={handleStartNewSession}
              >
                <Ionicons name="add" size={18} color="#15803D" />
              </Pressable>
              <Pressable onPress={closeAdvisor} style={styles.closeBtn}>
                <Ionicons name="close" size={20} color="#475569" />
              </Pressable>
            </View>
          </View>

          {/* ==================== 模型秒切下拉面板 ==================== */}
          {showModelPicker && (
            <View style={styles.modelDrawer}>
              <Text style={styles.modelDrawerTitle}>
                切换当前会话模型（全部支持全软件工具调用）：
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
                          numberOfLines={1}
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

          {/* ==================== 历史话题管理面板 ==================== */}
          {showHistoryDrawer ? (
            <View style={styles.historyDrawerWrap}>
              <View style={styles.historySearchRow}>
                <View style={styles.historySearchBox}>
                  <Ionicons name="search" size={15} color="#94A3B8" />
                  <TextInput
                    style={styles.historySearchInput}
                    value={historySearch}
                    onChangeText={setHistorySearch}
                    placeholder="搜索历史话题标题或内容..."
                    placeholderTextColor="#94A3B8"
                  />
                </View>
                <Pressable
                  style={styles.historyNewFullBtn}
                  onPress={handleStartNewSession}
                >
                  <Ionicons name="add" size={16} color="#FFFFFF" />
                  <Text style={styles.historyNewFullText}>开启新话题</Text>
                </Pressable>
              </View>

              <SheetScrollView
                style={{ flex: 1 }}
                contentContainerStyle={styles.historyListContent}
                keyboardShouldPersistTaps="handled"
              >
                {filteredSessions.length === 0 ? (
                  <Text style={styles.emptyHistoryHint}>
                    暂无匹配的历史会话
                  </Text>
                ) : (
                  filteredSessions.map((sess) => {
                    const isCurrent = currentSession?.id === sess.id;
                    const isRenaming = renamingSessionId === sess.id;
                    return (
                      <View
                        key={sess.id}
                        style={[
                          styles.sessionCard,
                          isCurrent && styles.sessionCardActive,
                        ]}
                      >
                        {isRenaming ? (
                          <View style={styles.renameRow}>
                            <TextInput
                              style={styles.renameInput}
                              value={renameText}
                              onChangeText={setRenameText}
                              autoFocus
                            />
                            <Pressable
                              style={styles.renameSaveBtn}
                              onPress={() => handleSaveRename(sess.id)}
                            >
                              <Text style={styles.renameSaveText}>保存</Text>
                            </Pressable>
                          </View>
                        ) : (
                          <Pressable
                            style={{ flex: 1, gap: 3 }}
                            onPress={() => handleSelectSession(sess)}
                          >
                            <View style={styles.sessionTitleRow}>
                              <Text
                                style={[
                                  styles.sessionTitle,
                                  isCurrent && { color: '#15803D' },
                                ]}
                                numberOfLines={1}
                              >
                                {sess.title}
                              </Text>
                              <Text style={styles.sessionMeta}>
                                {sess.updatedAt.slice(5, 16).replace('T', ' ')}{' '}
                                · {sess.messageCount}条
                              </Text>
                            </View>
                            {sess.previewText ? (
                              <Text
                                style={styles.sessionPreview}
                                numberOfLines={1}
                              >
                                {sess.previewText}
                              </Text>
                            ) : null}
                          </Pressable>
                        )}

                        {!isRenaming && (
                          <View style={styles.sessionIconBtns}>
                            <Pressable
                              hitSlop={8}
                              onPress={() => {
                                setRenamingSessionId(sess.id);
                                setRenameText(sess.title);
                              }}
                            >
                              <Ionicons
                                name="pencil-outline"
                                size={16}
                                color="#64748B"
                              />
                            </Pressable>
                            <Pressable
                              hitSlop={8}
                              onPress={() => handleDeleteSession(sess)}
                            >
                              <Ionicons
                                name="trash-outline"
                                size={16}
                                color="#94A3B8"
                              />
                            </Pressable>
                          </View>
                        )}
                      </View>
                    );
                  })
                )}
              </SheetScrollView>
            </View>
          ) : (
            <>
              {/* ==================== 主对话消息流 ==================== */}
              <SheetScrollView
                ref={scrollRef}
                style={styles.chatArea}
                contentContainerStyle={styles.chatContent}
                keyboardShouldPersistTaps="handled"
              >
                {messages.length === 0 && !loading && (
                  <View style={styles.welcomeCard}>
                    <Text style={styles.welcomeTitle}>
                      统一 AI 聊天中心 · 全软件功能开放操控
                    </Text>
                    <Text style={styles.welcomeSub}>
                      不仅能自由探讨营养、健身、食谱话题，还能直接用自然语言让我帮你**查历史会话、记早午晚餐、改克数加调料、增删备忘录、管理厨房食材或记录体重**：
                    </Text>
                    <View style={styles.exampleBox}>
                      <Text style={styles.exampleLine}>
                        · “去看一下我们昨天聊晚饭的历史会话，对比今天有什么变化”
                      </Text>
                      <Text style={styles.exampleLine}>
                        · “帮我在今天晚餐记上 150g 鸡胸肉和 100g 东北大米”
                      </Text>
                      <Text style={styles.exampleLine}>
                        · “帮我记一条备忘：下午喝了一杯冰美式，并把今天设为运动日”
                      </Text>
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
                        {/* 本轮 AI 调用的软件工具回执卡片 */}
                        {!isUser && msg.toolCalls && msg.toolCalls.length > 0 && (
                          <View style={styles.toolTraceBox}>
                            {msg.toolCalls.map((tc, idx) => (
                              <View key={idx} style={styles.toolTraceRow}>
                                <Ionicons
                                  name={
                                    tc.ok ? 'checkmark-circle' : 'alert-circle'
                                  }
                                  size={13}
                                  color={tc.ok ? '#16A34A' : '#DC2626'}
                                />
                                <Text style={styles.toolTraceText}>
                                  {tc.summary}
                                </Text>
                              </View>
                            ))}
                          </View>
                        )}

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

                        {msg.modelUsed && (
                          <Text style={styles.modelFootnote}>
                            {msg.modelUsed}
                          </Text>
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
                      <Text style={styles.loadingText}>{progressText}</Text>
                    </View>
                  </View>
                )}
              </SheetScrollView>

              {/* ==================== 底部常驻快捷一键 Prompt 胶囊条 ==================== */}
              <View style={styles.quickStripWrap}>
                <SheetHorizontalScroll
                  contentContainerStyle={styles.quickStripContent}
                >
                  {quickActionChips.map((chip, idx) => (
                    <Pressable
                      key={idx}
                      style={styles.quickChip}
                      disabled={loading}
                      onPress={() => handleSendInput(chip.prompt)}
                    >
                      <Text style={styles.quickChipText}>{chip.label}</Text>
                    </Pressable>
                  ))}
                </SheetHorizontalScroll>
              </View>

              {/* ==================== 语音与文字输入栏 ==================== */}
              <View style={styles.inputBar}>
                <VoiceRecordButton
                  compact
                  onTranscribed={(txt) => {
                    handleSendInput(txt);
                  }}
                />
                <TextInput
                  style={styles.chatInput}
                  value={input}
                  onChangeText={setInput}
                  placeholder="自由聊营养健身，或让我查历史、记餐、改备忘..."
                  placeholderTextColor="#94A3B8"
                  multiline
                />
                <Pressable
                  style={[
                    styles.sendBtn,
                    (!input.trim() || loading) && { opacity: 0.45 },
                  ]}
                  disabled={!input.trim() || loading}
                  onPress={() => handleSendInput(input)}
                >
                  <Ionicons name="send" size={18} color="#FFFFFF" />
                </Pressable>
              </View>
            </>
          )}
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
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 10,
    paddingTop: 4,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  historyToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    flexShrink: 0,
  },
  historyToggleBtnActive: {
    backgroundColor: '#0F172A',
  },
  historyToggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
  },
  headerCenter: {
    flex: 1,
    flexShrink: 1,
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  modelSwitchChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginTop: 3,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 9,
    maxWidth: '100%',
  },
  modelSwitchText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  newChatBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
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
    flex: 1,
    fontSize: 13,
    color: '#334155',
  },
  modelOptionTextSelected: {
    color: '#15803D',
    fontWeight: '700',
  },
  historyDrawerWrap: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  historySearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  historySearchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  historySearchInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#0F172A',
    paddingVertical: 0,
  },
  historyNewFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#16A34A',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  historyNewFullText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  historyListContent: {
    padding: 12,
    gap: 8,
    paddingBottom: 30,
  },
  emptyHistoryHint: {
    textAlign: 'center',
    color: '#94A3B8',
    fontSize: 13.5,
    paddingVertical: 36,
  },
  sessionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  sessionCardActive: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  sessionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sessionTitle: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  sessionMeta: {
    fontSize: 11,
    color: '#94A3B8',
    fontWeight: '600',
  },
  sessionPreview: {
    fontSize: 12.5,
    color: '#64748B',
  },
  sessionIconBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  renameRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  renameInput: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 14,
    color: '#0F172A',
  },
  renameSaveBtn: {
    backgroundColor: '#16A34A',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  renameSaveText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  chatArea: {
    flex: 1,
  },
  chatContent: {
    padding: 14,
    paddingBottom: 20,
    gap: 12,
  },
  welcomeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  welcomeTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  welcomeSub: {
    fontSize: 13,
    color: '#475569',
    lineHeight: 19,
  },
  exampleBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: 11,
    padding: 10,
    gap: 5,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  exampleLine: {
    fontSize: 12.5,
    color: '#15803D',
    fontWeight: '600',
    lineHeight: 18,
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
    maxWidth: '90%',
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
  toolTraceBox: {
    backgroundColor: '#F0FDF4',
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 7,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#BBF7D0',
    gap: 4,
  },
  toolTraceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  toolTraceText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#14532D',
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
    color: '#15803D',
    fontWeight: '600',
  },
  quickStripWrap: {
    backgroundColor: '#FFFFFF',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    paddingVertical: 7,
  },
  quickStripContent: {
    paddingHorizontal: 12,
    gap: 7,
  },
  quickChip: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 14,
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    paddingBottom: Platform.OS === 'ios' ? 24 : 11,
    backgroundColor: '#FFFFFF',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
  },
  chatInput: {
    flex: 1,
    maxHeight: 100,
    minHeight: 42,
    backgroundColor: '#F1F5F9',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 14.5,
    color: '#0F172A',
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
