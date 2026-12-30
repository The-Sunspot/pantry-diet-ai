import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  AddDishGroupInput,
  addDishGroupsBatch,
  addQuickMemo,
  applyDayMealMutations,
  clearLocalUsageLogs,
  deleteDishGroup,
  deleteIngredient,
  deleteMealItem,
  deleteQuickMemo,
  deleteSavedRecipe,
  deleteWeightRecord,
  emptyAllTrash,
  getDishGroupsByDate,
  getLocalUsageSummary,
  getMonthCalorieMap,
  getRecentDailyMacroTotals,
  hardDeleteTrashedEntry,
  listChatSessions,
  listIngredients,
  listQuickMemosByDate,
  listSavedRecipes,
  listTrashedItems,
  listWeightRecords,
  loadAIProviders,
  loadAIRouting,
  loadBodyProfile,
  loadDayTrainingModesMap,
  loadUserGoals,
  markQuickMemosConverted,
  replaceDayDishGroupsSnapshot,
  restoreIngredientExact,
  restoreRecipeExact,
  restoreTrashedEntry,
  saveAIProviders,
  saveAIRouting,
  saveBodyProfile,
  saveIngredient,
  saveIngredientsBatch,
  saveRecipeTemplate,
  saveUserGoals,
  saveWeightRecord,
  setDayTrainingMode,
  toggleIngredientPin,
  updateDishGroupFull,
  UpdateDishGroupFullPayload,
  updateMealItemGrams,
  updateQuickMemoContent,
} from '../db/database';
import {
  DEFAULT_AI_PROVIDERS,
  DEFAULT_AI_ROUTING,
  DEFAULT_BODY_PROFILE,
  DEFAULT_USER_GOALS,
} from '../db/seedData';
import {
  AIChatSession,
  AIProviderConfig,
  AIRoutingConfig,
  BodyProfile,
  BodyWeightRecord,
  ChatContextScope,
  DailyMacroHistoryPoint,
  DayMealMutationOp,
  DayTrainingMode,
  DishGroup,
  DynamicGoalComputation,
  Ingredient,
  LocalUsageSummary,
  QuickMemoItem,
  SavedRecipe,
  TrashedItem,
  UserGoals,
} from '../types/models';
import { AppTabKey } from '../services/aiHarness';
import { computeDynamicDailyGoals } from '../utils/bodyMetrics';
import { formatDateKey, parseDateKey } from '../utils/nutrition';

const EMPTY_USAGE: LocalUsageSummary = {
  totalCalls: 0,
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalTokens: 0,
  totalEstimatedCostUsd: 0,
  todayTokens: 0,
  todayCostUsd: 0,
  byModel: [],
};

interface AppContextValue {
  ready: boolean;
  activeTab: AppTabKey;
  setActiveTab: (tab: AppTabKey) => void;
  selectedDate: string;
  setSelectedDate: (dateStr: string) => void;
  ingredients: Ingredient[];
  recipes: SavedRecipe[];
  trashedItems: TrashedItem[];
  dayGroups: DishGroup[];
  dayMemos: QuickMemoItem[];
  chatSessions: AIChatSession[];
  monthCalories: Record<string, number>;
  /** 当前生效的每日目标（开启自动动态目标时为科学公式+休息/运动日实时计算值） */
  goals: UserGoals;
  manualGoals: UserGoals;
  bodyProfile: BodyProfile;
  weightLogs: BodyWeightRecord[];
  dietHistory: DailyMacroHistoryPoint[];
  dayTrainingModes: Record<string, DayTrainingMode>;
  selectedDayTrainingMode: DayTrainingMode;
  dynamicGoalInfo: DynamicGoalComputation;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  usageSummary: LocalUsageSummary;

  activeAdvisorScope: ChatContextScope | null;
  openAdvisor: (scope?: ChatContextScope) => void;
  closeAdvisor: () => void;
  refreshChatSessions: () => Promise<AIChatSession[]>;

  refreshAll: () => Promise<void>;
  refreshTrash: () => Promise<void>;
  refreshUsageSummary: () => Promise<void>;
  resetUsageLogsAction: () => Promise<void>;
  refreshMonthMap: (year: number, monthZeroIndexed: number) => Promise<void>;
  upsertIngredientAction: (
    input: Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      createdAt?: string;
    }
  ) => Promise<Ingredient>;
  saveIngredientsBatchAction: (
    inputs: (Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
      id?: string;
      createdAt?: string;
    })[]
  ) => Promise<void>;
  restoreIngredientAction: (ing: Ingredient) => Promise<void>;
  togglePinAction: (id: string, isPinned: boolean) => Promise<void>;
  removeIngredientAction: (id: string) => Promise<void>;

  saveRecipeAction: (
    input: Omit<SavedRecipe, 'id' | 'updatedAt' | 'usageCount'> & {
      id?: string;
      usageCount?: number;
    }
  ) => Promise<SavedRecipe>;
  restoreRecipeAction: (rec: SavedRecipe) => Promise<void>;
  removeRecipeAction: (id: string) => Promise<void>;

  restoreFromTrashAction: (
    kind: 'ingredient' | 'recipe',
    id: string
  ) => Promise<void>;
  hardDeleteFromTrashAction: (
    kind: 'ingredient' | 'recipe',
    id: string
  ) => Promise<void>;
  emptyTrashAction: () => Promise<void>;

  addMealGroupsAction: (inputs: AddDishGroupInput[]) => Promise<void>;
  updateDishGroupFullAction: (
    groupId: string,
    payload: UpdateDishGroupFullPayload
  ) => Promise<void>;
  applyDayMutationsAction: (
    dateStr: string,
    mutations: DayMealMutationOp[]
  ) => Promise<void>;
  restoreDaySnapshotAction: (
    dateStr: string,
    snapshot: DishGroup[]
  ) => Promise<void>;
  changeMealItemGramsAction: (itemId: string, grams: number) => Promise<void>;
  removeMealItemAction: (itemId: string) => Promise<void>;
  removeDishGroupAction: (groupId: string) => Promise<void>;

  addQuickMemoAction: (content: string) => Promise<QuickMemoItem>;
  editQuickMemoAction: (id: string, content: string) => Promise<void>;
  markMemosConvertedAction: (
    ids: string[],
    isConverted: boolean
  ) => Promise<void>;
  removeQuickMemoAction: (id: string) => Promise<void>;

  updateGoalsAction: (
    goals: UserGoals,
    disableAutoSync?: boolean
  ) => Promise<void>;
  updateBodyProfileAction: (profile: BodyProfile) => Promise<void>;
  addWeightRecordAction: (
    input: Omit<BodyWeightRecord, 'id' | 'measuredAt'> & {
      id?: string;
      measuredAt?: string;
    }
  ) => Promise<BodyWeightRecord>;
  removeWeightRecordAction: (id: string) => Promise<void>;
  setDayTrainingModeAction: (
    dateStr: string,
    mode: DayTrainingMode
  ) => Promise<void>;
  updateProvidersAction: (providers: AIProviderConfig[]) => Promise<void>;
  updateRoutingAction: (routing: AIRoutingConfig) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTabKey>('daily');
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    formatDateKey(new Date())
  );
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [recipes, setRecipes] = useState<SavedRecipe[]>([]);
  const [trashedItems, setTrashedItems] = useState<TrashedItem[]>([]);
  const [dayGroups, setDayGroups] = useState<DishGroup[]>([]);
  const [dayMemos, setDayMemos] = useState<QuickMemoItem[]>([]);
  const [chatSessions, setChatSessions] = useState<AIChatSession[]>([]);
  const [monthCalories, setMonthCalories] = useState<Record<string, number>>(
    {}
  );
  const [manualGoals, setManualGoals] =
    useState<UserGoals>(DEFAULT_USER_GOALS);
  const [bodyProfile, setBodyProfile] =
    useState<BodyProfile>(DEFAULT_BODY_PROFILE);
  const [weightLogs, setWeightLogs] = useState<BodyWeightRecord[]>([]);
  const [dietHistory, setDietHistory] = useState<DailyMacroHistoryPoint[]>([]);
  const [dayTrainingModes, setDayTrainingModes] = useState<
    Record<string, DayTrainingMode>
  >({});
  const [providers, setProviders] =
    useState<AIProviderConfig[]>(DEFAULT_AI_PROVIDERS);
  const [routing, setRouting] = useState<AIRoutingConfig>(DEFAULT_AI_ROUTING);
  const [usageSummary, setUsageSummary] =
    useState<LocalUsageSummary>(EMPTY_USAGE);
  const [activeAdvisorScope, setActiveAdvisorScope] =
    useState<ChatContextScope | null>(null);

  const refreshUsageSummary = useCallback(async () => {
    const u = await getLocalUsageSummary();
    setUsageSummary(u);
  }, []);

  const refreshTrash = useCallback(async () => {
    const t = await listTrashedItems();
    setTrashedItems(t);
  }, []);

  const resetUsageLogsAction = useCallback(async () => {
    await clearLocalUsageLogs();
    await refreshUsageSummary();
  }, [refreshUsageSummary]);

  const refreshMonthMap = useCallback(
    async (year: number, monthZeroIndexed: number) => {
      const map = await getMonthCalorieMap(year, monthZeroIndexed);
      setMonthCalories(map);
    },
    []
  );

  const refreshDayAndPantry = useCallback(
    async (dateStr: string) => {
      const [ings, recs, trs, grps, mems, dHist] = await Promise.all([
        listIngredients(),
        listSavedRecipes(),
        listTrashedItems(),
        getDishGroupsByDate(dateStr),
        listQuickMemosByDate(dateStr),
        getRecentDailyMacroTotals(35),
      ]);
      setIngredients(ings);
      setRecipes(recs);
      setTrashedItems(trs);
      setDayGroups(grps);
      setDayMemos(mems);
      setDietHistory(dHist);
      const d = parseDateKey(dateStr);
      await refreshMonthMap(d.getFullYear(), d.getMonth());
    },
    [refreshMonthMap]
  );

  const refreshChatSessions = useCallback(async () => {
    const list = await listChatSessions(60);
    setChatSessions(list);
    return list;
  }, []);

  const refreshAll = useCallback(async () => {
    const [g, bp, p, r, u, wLogs, tModes, cSessions] = await Promise.all([
      loadUserGoals(),
      loadBodyProfile(),
      loadAIProviders(),
      loadAIRouting(),
      getLocalUsageSummary(),
      listWeightRecords(120),
      loadDayTrainingModesMap(),
      listChatSessions(60),
    ]);
    setManualGoals(g);
    setBodyProfile(bp);
    setProviders(p);
    setRouting(r);
    setUsageSummary(u);
    setWeightLogs(wLogs);
    setDayTrainingModes(tModes);
    setChatSessions(cSessions);
    await refreshDayAndPantry(selectedDate);
  }, [refreshDayAndPantry, selectedDate]);

  useEffect(() => {
    (async () => {
      try {
        await refreshAll();
      } finally {
        setReady(true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      const d = parseDateKey(selectedDate);
      const [grps, mems, map] = await Promise.all([
        getDishGroupsByDate(selectedDate),
        listQuickMemosByDate(selectedDate),
        getMonthCalorieMap(d.getFullYear(), d.getMonth()),
      ]);
      if (!cancelled) {
        setDayGroups(grps);
        setDayMemos(mems);
        setMonthCalories(map);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDate, ready]);

  const upsertIngredientAction = useCallback(
    async (
      input: Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
        id?: string;
        createdAt?: string;
      }
    ) => {
      const saved = await saveIngredient(input);
      setIngredients(await listIngredients());
      return saved;
    },
    []
  );

  const saveIngredientsBatchAction = useCallback(
    async (
      inputs: (Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
        id?: string;
        createdAt?: string;
      })[]
    ) => {
      await saveIngredientsBatch(inputs);
      setIngredients(await listIngredients());
    },
    []
  );

  const restoreIngredientAction = useCallback(async (ing: Ingredient) => {
    await restoreIngredientExact(ing);
    const [ings, trs] = await Promise.all([
      listIngredients(),
      listTrashedItems(),
    ]);
    setIngredients(ings);
    setTrashedItems(trs);
  }, []);

  const togglePinAction = useCallback(async (id: string, isPinned: boolean) => {
    await toggleIngredientPin(id, isPinned);
    setIngredients(await listIngredients());
  }, []);

  const removeIngredientAction = useCallback(async (id: string) => {
    await deleteIngredient(id);
    const [ings, trs] = await Promise.all([
      listIngredients(),
      listTrashedItems(),
    ]);
    setIngredients(ings);
    setTrashedItems(trs);
  }, []);

  const saveRecipeAction = useCallback(
    async (
      input: Omit<SavedRecipe, 'id' | 'updatedAt' | 'usageCount'> & {
        id?: string;
        usageCount?: number;
      }
    ) => {
      const saved = await saveRecipeTemplate(input);
      setRecipes(await listSavedRecipes());
      return saved;
    },
    []
  );

  const restoreRecipeAction = useCallback(async (rec: SavedRecipe) => {
    await restoreRecipeExact(rec);
    const [recs, trs] = await Promise.all([
      listSavedRecipes(),
      listTrashedItems(),
    ]);
    setRecipes(recs);
    setTrashedItems(trs);
  }, []);

  const removeRecipeAction = useCallback(async (id: string) => {
    await deleteSavedRecipe(id);
    const [recs, trs] = await Promise.all([
      listSavedRecipes(),
      listTrashedItems(),
    ]);
    setRecipes(recs);
    setTrashedItems(trs);
  }, []);

  const restoreFromTrashAction = useCallback(
    async (kind: 'ingredient' | 'recipe', id: string) => {
      await restoreTrashedEntry(kind, id);
      const [ings, recs, trs] = await Promise.all([
        listIngredients(),
        listSavedRecipes(),
        listTrashedItems(),
      ]);
      setIngredients(ings);
      setRecipes(recs);
      setTrashedItems(trs);
    },
    []
  );

  const hardDeleteFromTrashAction = useCallback(
    async (kind: 'ingredient' | 'recipe', id: string) => {
      await hardDeleteTrashedEntry(kind, id);
      setTrashedItems(await listTrashedItems());
    },
    []
  );

  const emptyTrashAction = useCallback(async () => {
    await emptyAllTrash();
    setTrashedItems([]);
  }, []);

  const addMealGroupsAction = useCallback(
    async (inputs: AddDishGroupInput[]) => {
      await addDishGroupsBatch(inputs);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const updateDishGroupFullAction = useCallback(
    async (groupId: string, payload: UpdateDishGroupFullPayload) => {
      await updateDishGroupFull(groupId, payload);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const applyDayMutationsAction = useCallback(
    async (dateStr: string, mutations: DayMealMutationOp[]) => {
      await applyDayMealMutations(dateStr, mutations);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const restoreDaySnapshotAction = useCallback(
    async (dateStr: string, snapshot: DishGroup[]) => {
      await replaceDayDishGroupsSnapshot(dateStr, snapshot);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const changeMealItemGramsAction = useCallback(
    async (itemId: string, grams: number) => {
      await updateMealItemGrams(itemId, grams);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const removeMealItemAction = useCallback(
    async (itemId: string) => {
      await deleteMealItem(itemId);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const removeDishGroupAction = useCallback(
    async (groupId: string) => {
      await deleteDishGroup(groupId);
      await refreshDayAndPantry(selectedDate);
    },
    [refreshDayAndPantry, selectedDate]
  );

  const addQuickMemoAction = useCallback(
    async (content: string) => {
      const created = await addQuickMemo(selectedDate, content);
      setDayMemos(await listQuickMemosByDate(selectedDate));
      return created;
    },
    [selectedDate]
  );

  const editQuickMemoAction = useCallback(
    async (id: string, content: string) => {
      await updateQuickMemoContent(id, content);
      setDayMemos(await listQuickMemosByDate(selectedDate));
    },
    [selectedDate]
  );

  const markMemosConvertedAction = useCallback(
    async (ids: string[], isConverted: boolean) => {
      await markQuickMemosConverted(ids, isConverted);
      setDayMemos(await listQuickMemosByDate(selectedDate));
    },
    [selectedDate]
  );

  const removeQuickMemoAction = useCallback(
    async (id: string) => {
      await deleteQuickMemo(id);
      setDayMemos(await listQuickMemosByDate(selectedDate));
    },
    [selectedDate]
  );

  const updateGoalsAction = useCallback(
    async (newGoals: UserGoals, disableAutoSync = false) => {
      await saveUserGoals(newGoals);
      setManualGoals(newGoals);
      if (disableAutoSync) {
        const nextProfile = { ...bodyProfile, autoSyncGoals: false };
        await saveBodyProfile(nextProfile);
        setBodyProfile(nextProfile);
      }
    },
    [bodyProfile]
  );

  const updateBodyProfileAction = useCallback(async (next: BodyProfile) => {
    await saveBodyProfile(next);
    setBodyProfile(next);
  }, []);

  const addWeightRecordAction = useCallback(
    async (
      input: Omit<BodyWeightRecord, 'id' | 'measuredAt'> & {
        id?: string;
        measuredAt?: string;
      }
    ) => {
      const saved = await saveWeightRecord(input);
      setWeightLogs(await listWeightRecords(120));
      return saved;
    },
    []
  );

  const removeWeightRecordAction = useCallback(async (id: string) => {
    await deleteWeightRecord(id);
    setWeightLogs(await listWeightRecords(120));
  }, []);

  const setDayTrainingModeAction = useCallback(
    async (dateStr: string, mode: DayTrainingMode) => {
      await setDayTrainingMode(dateStr, mode);
      setDayTrainingModes((prev) => ({ ...prev, [dateStr]: mode }));
    },
    []
  );

  const selectedDayTrainingMode: DayTrainingMode =
    dayTrainingModes[selectedDate] || 'rest';

  const dynamicGoalInfo = useMemo(
    () =>
      computeDynamicDailyGoals({
        profile: bodyProfile,
        latestWeight: weightLogs[0] || null,
        trainingMode: selectedDayTrainingMode,
        currentSodiumGoal: manualGoals.dailySodium,
      }),
    [bodyProfile, weightLogs, selectedDayTrainingMode, manualGoals.dailySodium]
  );

  const effectiveGoals: UserGoals = bodyProfile.autoSyncGoals
    ? dynamicGoalInfo.goals
    : manualGoals;

  const updateProvidersAction = useCallback(
    async (newProviders: AIProviderConfig[]) => {
      await saveAIProviders(newProviders);
      setProviders(newProviders);
    },
    []
  );

  const updateRoutingAction = useCallback(
    async (newRouting: AIRoutingConfig) => {
      await saveAIRouting(newRouting);
      setRouting(newRouting);
    },
    []
  );

  const openAdvisor = useCallback((scope?: ChatContextScope) => {
    setActiveAdvisorScope(scope || { type: 'general' });
  }, []);

  const closeAdvisor = useCallback(() => {
    setActiveAdvisorScope(null);
    refreshUsageSummary();
  }, [refreshUsageSummary]);

  return (
    <AppContext.Provider
      value={{
        ready,
        activeTab,
        setActiveTab,
        selectedDate,
        setSelectedDate,
        ingredients,
        recipes,
        trashedItems,
        dayGroups,
        dayMemos,
        chatSessions,
        monthCalories,
        goals: effectiveGoals,
        manualGoals,
        bodyProfile,
        weightLogs,
        dietHistory,
        dayTrainingModes,
        selectedDayTrainingMode,
        dynamicGoalInfo,
        providers,
        routing,
        usageSummary,
        activeAdvisorScope,
        openAdvisor,
        closeAdvisor,
        refreshChatSessions,
        refreshAll,
        refreshTrash,
        refreshUsageSummary,
        resetUsageLogsAction,
        refreshMonthMap,
        upsertIngredientAction,
        saveIngredientsBatchAction,
        restoreIngredientAction,
        togglePinAction,
        removeIngredientAction,
        saveRecipeAction,
        restoreRecipeAction,
        removeRecipeAction,
        restoreFromTrashAction,
        hardDeleteFromTrashAction,
        emptyTrashAction,
        addMealGroupsAction,
        updateDishGroupFullAction,
        applyDayMutationsAction,
        restoreDaySnapshotAction,
        changeMealItemGramsAction,
        removeMealItemAction,
        removeDishGroupAction,
        addQuickMemoAction,
        editQuickMemoAction,
        markMemosConvertedAction,
        removeQuickMemoAction,
        updateGoalsAction,
        updateBodyProfileAction,
        addWeightRecordAction,
        removeWeightRecordAction,
        setDayTrainingModeAction,
        updateProvidersAction,
        updateRoutingAction,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
