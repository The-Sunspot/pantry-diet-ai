import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  AddDishGroupInput,
  addDishGroupsBatch,
  applyDayMealMutations,
  clearLocalUsageLogs,
  deleteDishGroup,
  deleteIngredient,
  deleteMealItem,
  deleteSavedRecipe,
  emptyAllTrash,
  getDishGroupsByDate,
  getLocalUsageSummary,
  getMonthCalorieMap,
  hardDeleteTrashedEntry,
  listIngredients,
  listSavedRecipes,
  listTrashedItems,
  loadAIProviders,
  loadAIRouting,
  loadUserGoals,
  replaceDayDishGroupsSnapshot,
  restoreIngredientExact,
  restoreRecipeExact,
  restoreTrashedEntry,
  saveAIProviders,
  saveAIRouting,
  saveIngredient,
  saveIngredientsBatch,
  saveRecipeTemplate,
  saveUserGoals,
  toggleIngredientPin,
  updateDishGroupFull,
  UpdateDishGroupFullPayload,
  updateMealItemGrams,
} from '../db/database';
import {
  DEFAULT_AI_PROVIDERS,
  DEFAULT_AI_ROUTING,
  DEFAULT_USER_GOALS,
} from '../db/seedData';
import {
  AIProviderConfig,
  AIRoutingConfig,
  ChatContextScope,
  DayMealMutationOp,
  DishGroup,
  Ingredient,
  LocalUsageSummary,
  SavedRecipe,
  TrashedItem,
  UserGoals,
} from '../types/models';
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
  selectedDate: string;
  setSelectedDate: (dateStr: string) => void;
  ingredients: Ingredient[];
  recipes: SavedRecipe[];
  trashedItems: TrashedItem[];
  dayGroups: DishGroup[];
  monthCalories: Record<string, number>;
  goals: UserGoals;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  usageSummary: LocalUsageSummary;

  activeAdvisorScope: ChatContextScope | null;
  openAdvisor: (scope: ChatContextScope) => void;
  closeAdvisor: () => void;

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

  updateGoalsAction: (goals: UserGoals) => Promise<void>;
  updateProvidersAction: (providers: AIProviderConfig[]) => Promise<void>;
  updateRoutingAction: (routing: AIRoutingConfig) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    formatDateKey(new Date())
  );
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [recipes, setRecipes] = useState<SavedRecipe[]>([]);
  const [trashedItems, setTrashedItems] = useState<TrashedItem[]>([]);
  const [dayGroups, setDayGroups] = useState<DishGroup[]>([]);
  const [monthCalories, setMonthCalories] = useState<Record<string, number>>(
    {}
  );
  const [goals, setGoals] = useState<UserGoals>(DEFAULT_USER_GOALS);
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
      const [ings, recs, trs, grps] = await Promise.all([
        listIngredients(),
        listSavedRecipes(),
        listTrashedItems(),
        getDishGroupsByDate(dateStr),
      ]);
      setIngredients(ings);
      setRecipes(recs);
      setTrashedItems(trs);
      setDayGroups(grps);
      const d = parseDateKey(dateStr);
      await refreshMonthMap(d.getFullYear(), d.getMonth());
    },
    [refreshMonthMap]
  );

  const refreshAll = useCallback(async () => {
    const [g, p, r, u] = await Promise.all([
      loadUserGoals(),
      loadAIProviders(),
      loadAIRouting(),
      getLocalUsageSummary(),
    ]);
    setGoals(g);
    setProviders(p);
    setRouting(r);
    setUsageSummary(u);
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
      const [grps, map] = await Promise.all([
        getDishGroupsByDate(selectedDate),
        getMonthCalorieMap(d.getFullYear(), d.getMonth()),
      ]);
      if (!cancelled) {
        setDayGroups(grps);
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

  const updateGoalsAction = useCallback(async (newGoals: UserGoals) => {
    await saveUserGoals(newGoals);
    setGoals(newGoals);
  }, []);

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

  const openAdvisor = useCallback((scope: ChatContextScope) => {
    setActiveAdvisorScope(scope);
  }, []);

  const closeAdvisor = useCallback(() => {
    setActiveAdvisorScope(null);
    refreshUsageSummary();
  }, [refreshUsageSummary]);

  return (
    <AppContext.Provider
      value={{
        ready,
        selectedDate,
        setSelectedDate,
        ingredients,
        recipes,
        trashedItems,
        dayGroups,
        monthCalories,
        goals,
        providers,
        routing,
        usageSummary,
        activeAdvisorScope,
        openAdvisor,
        closeAdvisor,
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
        updateGoalsAction,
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
