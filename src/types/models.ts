export type IngredientCategory =
  | 'staple'
  | 'protein'
  | 'veg_fruit'
  | 'seasoning'
  | 'snack_drink'
  | 'other';

export const CATEGORY_LABELS: Record<IngredientCategory, string> = {
  staple: '主食米面',
  protein: '肉蛋奶豆',
  veg_fruit: '蔬菜水果',
  seasoning: '调料油脂',
  snack_drink: '零食饮品',
  other: '其他食材',
};

export type IngredientSourceType = 'label_scan' | 'public_standard' | 'manual';

export interface Ingredient {
  id: string;
  name: string;
  brandOrNote: string;
  category: IngredientCategory;
  unitLabel: 'g' | 'ml';
  defaultGrams: number;
  caloriesPer100: number; // kcal per 100g/100ml
  proteinPer100: number; // g
  fatPer100: number; // g
  carbsPer100: number; // g
  sodiumPer100: number; // mg
  sourceType: IngredientSourceType;
  isPinned: boolean;
  usageCount: number;
  imageUri?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export const MEAL_LABELS: Record<MealType, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  snack: '加餐',
};

export const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

export interface QuickMemoItem {
  id: string;
  date: string; // YYYY-MM-DD
  timeLabel: string; // HH:mm
  content: string;
  isConverted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MealItemRecord {
  id: string;
  groupId: string;
  ingredientId: string | null;
  ingredientName: string;
  grams: number;
  unitLabel: 'g' | 'ml';
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  sodium: number;
  caloriesPer100: number;
  proteinPer100: number;
  fatPer100: number;
  carbsPer100: number;
  sodiumPer100: number;
}

export interface DishGroup {
  id: string;
  date: string; // YYYY-MM-DD
  mealType: MealType;
  name: string;
  isSingleItem: boolean;
  note: string;
  createdAt: string;
  items: MealItemRecord[];
}

export interface RecipeTemplateItem {
  ingredientId: string | null;
  ingredientName: string;
  grams: number;
  unitLabel: 'g' | 'ml';
  caloriesPer100: number;
  proteinPer100: number;
  fatPer100: number;
  carbsPer100: number;
  sodiumPer100: number;
}

export interface SavedRecipe {
  id: string;
  name: string;
  note: string;
  items: RecipeTemplateItem[];
  usageCount: number;
  deletedAt?: string | null;
  updatedAt: string;
}

export type TrashedItem =
  | { kind: 'ingredient'; item: Ingredient; deletedAt: string }
  | { kind: 'recipe'; item: SavedRecipe; deletedAt: string };

export interface MacroSummary {
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  sodium: number;
}

export interface UserGoals {
  dailyCalories: number;
  dailyProtein: number;
  dailyFat: number;
  dailyCarbs: number;
  dailySodium: number;
}

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active';

export const ACTIVITY_LEVEL_LABELS: Record<
  ActivityLevel,
  { title: string; subtitle: string; multiplier: number }
> = {
  sedentary: {
    title: '久坐办公',
    subtitle: '日常步数少，基本无额外运动 (×1.2)',
    multiplier: 1.2,
  },
  light: {
    title: '轻度活动',
    subtitle: '日常通勤走动或每周运动 1-2 次 (×1.375)',
    multiplier: 1.375,
  },
  moderate: {
    title: '规律运动',
    subtitle: '每周中等强度训练 3-5 次 (×1.55)',
    multiplier: 1.55,
  },
  active: {
    title: '高频训练',
    subtitle: '每周高强度训练 6-7 次或体力工作 (×1.725)',
    multiplier: 1.725,
  },
};

export type DayTrainingMode = 'rest' | 'workout';

export interface BodyProfile {
  sex: 'male' | 'female';
  age: number;
  heightCm: number;
  initialWeightKg: number;
  targetWeightKg: number;
  activityLevel: ActivityLevel;
  /** 期望每周减重公斤数（0 = 维持，0.25 = 温和，0.5 = 标准，0.75 = 偏快） */
  weeklyLossRateKg: number;
  /** 每公斤体重蛋白质克数（默认 1.8 g/kg） */
  proteinPerKg: number;
  /** 每公斤体重脂肪克数（默认 0.85 g/kg） */
  fatPerKg: number;
  /** 运动日额外补充热量（默认 +220 kcal，主要分配给碳水，避免依赖不准的手表卡路里） */
  workoutExtraKcal: number;
  /** 是否开启由身体档案 + 最新体重/体脂自动动态计算每日目标 */
  autoSyncGoals: boolean;
  /** 自适应校准后的真实 TDEE 覆盖值（可选，由 7-14 天饮食×体重反推一键采纳） */
  calibratedRestTdeeKcal?: number | null;
  /** 记忆上次成功直连的阿福体脂秤蓝牙设备 ID */
  preferredScaleDeviceId?: string | null;
  /** 用于写回 iOS「苹果健康」的快捷指令名称 */
  appleHealthShortcutName: string;
}

export type WeightRecordSource =
  | 'ble_scale'
  | 'apple_health'
  | 'ai_vision_voice'
  | 'manual';

export interface BodyWeightRecord {
  id: string;
  date: string; // YYYY-MM-DD
  measuredAt: string; // ISO string
  weightKg: number;
  bodyFatPct: number | null;
  bmi: number | null;
  fatFreeMassKg: number | null;
  skeletalMuscleKg: number | null;
  waterPct: number | null;
  impedanceOhm: number | null;
  bmrKcal: number | null;
  source: WeightRecordSource;
  note: string;
}

export interface DailyMacroHistoryPoint {
  date: string;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  sodium: number;
}

export interface DynamicGoalComputation {
  goals: UserGoals;
  formulaName: string;
  bmrKcal: number;
  restTdeeKcal: number;
  dailyDeficitKcal: number;
  safeMinCalories: number;
  hitSafeMinFloor: boolean;
  equationText: string;
  trainingMode: DayTrainingMode;
  workoutBonusKcal: number;
  referenceWeightKg: number;
  referenceBodyFatPct: number | null;
  referenceLbmKg: number | null;
  usedCalibratedTdee: boolean;
}

export interface RemoteModelMeta {
  id: string;
  name: string;
  modality?: string;
  promptPricePerM?: number;
  completionPricePerM?: number;
  contextLength?: number;
}

export interface AIProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
}

export interface TaskModelBinding {
  providerId: string;
  model: string;
}

export type STTMode = 'whisper_transcription' | 'chat_input_audio';

export interface STTRoutingBinding extends TaskModelBinding {
  mode: STTMode;
}

export type RoutableTaskSlot =
  | 'fallback'
  | 'vision'
  | 'fastParse'
  | 'deepAnalysis'
  | 'stt';

export const TASK_SLOT_LABELS: Record<RoutableTaskSlot, string> = {
  fallback: '系统基座兜底模型',
  vision: '拍照识营养表 (Vision)',
  fastParse: '一句话记餐快速解析',
  deepAnalysis: 'AI 营养与食谱顾问',
  stt: '语音转文字 (录音识别)',
};

export interface AIRoutingConfig {
  fallback: TaskModelBinding;
  vision: TaskModelBinding;
  fastParse: TaskModelBinding;
  deepAnalysis: TaskModelBinding;
  stt: STTRoutingBinding;
}

export interface AIModelRecommendation {
  modelId: string;
  providerId: string;
  targetSlot: RoutableTaskSlot;
  displayName: string;
  priceTag: string;
  reason: string;
}

export interface ProviderRemoteAccountInfo {
  providerId: string;
  currency: 'USD' | 'CNY';
  totalUsage?: number;
  todayUsage?: number;
  monthlyUsage?: number;
  remainingBalance?: number | null;
  label?: string;
  fetchedAt: string;
}

export interface LocalUsageSummary {
  totalCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  todayTokens: number;
  todayCostUsd: number;
  byModel: {
    providerId: string;
    model: string;
    calls: number;
    totalTokens: number;
    costUsd: number;
  }[];
}

export interface ChatContextScope {
  type?: 'general' | 'day' | 'meal' | 'dish' | 'week' | 'month' | 'body';
  date?: string;
  mealType?: MealType;
  dishGroupId?: string;
  title?: string;
  initialPrompt?: string;
  autoSendInitialPrompt?: boolean;
  startNewSession?: boolean;
  contextMarkdown?: string;
}

export interface DraftDishGroup {
  id: string;
  mealType: MealType;
  name: string;
  isSingleItem: boolean;
  note: string;
  items: DraftMealItem[];
}

export type DayMealMutationOp =
  | {
      op: 'update_item_grams';
      itemId: string;
      newGrams: number;
      description: string;
    }
  | {
      op: 'delete_item';
      itemId: string;
      description: string;
    }
  | {
      op: 'delete_group';
      groupId: string;
      description: string;
    }
  | {
      op: 'rename_group';
      groupId: string;
      newName: string;
      newMealType?: MealType;
      description: string;
    }
  | {
      op: 'add_item_to_group';
      groupId: string;
      ingredientId: string | null;
      ingredientName: string;
      grams: number;
      unitLabel: 'g' | 'ml';
      caloriesPer100: number;
      proteinPer100: number;
      fatPer100: number;
      carbsPer100: number;
      sodiumPer100: number;
      description: string;
    }
  | {
      op: 'add_new_group';
      mealType: MealType;
      name: string;
      isSingleItem: boolean;
      items: {
        ingredientId: string | null;
        ingredientName: string;
        grams: number;
        unitLabel: 'g' | 'ml';
        caloriesPer100: number;
        proteinPer100: number;
        fatPer100: number;
        carbsPer100: number;
        sodiumPer100: number;
      }[];
      description: string;
    };

export interface ParsedMealDraft {
  intent?: 'add' | 'modify';
  mealType?: MealType;
  summaryNote?: string;
  groups: DraftDishGroup[];
  mutations?: DayMealMutationOp[];
}

export interface ChatToolCallRecord {
  toolName: string;
  summary: string;
  ok: boolean;
}

export interface AIChatSession {
  id: string;
  title: string;
  previewText: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  sessionId?: string;
  role: 'user' | 'assistant';
  content: string;
  modelUsed?: string;
  toolCalls?: ChatToolCallRecord[];
  appliedChanges?: string[];
  undoSnapshot?: DishGroup[];
  undone?: boolean;
  createdAt: string;
}

export interface ParsedIngredientResult {
  name: string;
  brandOrNote: string;
  category: IngredientCategory;
  unitLabel: 'g' | 'ml';
  defaultGrams: number;
  caloriesPer100: number;
  proteinPer100: number;
  fatPer100: number;
  carbsPer100: number;
  sodiumPer100: number;
  sourceType: IngredientSourceType;
  conversionNote?: string;
}

export interface BatchIngredientReviewItem extends ParsedIngredientResult {
  draftId: string;
  selected: boolean;
  isPinned: boolean;
  existingDuplicateId?: string | null;
  existingDuplicateName?: string | null;
}

export interface BatchRecognizeResponse {
  summaryNote?: string;
  items: BatchIngredientReviewItem[];
}

export interface DraftMealItem {
  id: string;
  matchedIngredientId: string | null;
  ingredientName: string;
  isFromPantry: boolean;
  grams: number;
  unitLabel: 'g' | 'ml';
  caloriesPer100: number;
  proteinPer100: number;
  fatPer100: number;
  carbsPer100: number;
  sodiumPer100: number;
  saveToPantry?: boolean;
}

export interface FullBackupPayload {
  version: number;
  exportedAt: string;
  goals: UserGoals;
  bodyProfile?: BodyProfile;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  encryptedApiKeys?: Record<string, string>;
  ingredients: Ingredient[];
  recipes: SavedRecipe[];
  dishGroups: DishGroup[];
  memos?: QuickMemoItem[];
  weightLogs?: BodyWeightRecord[];
  dayTrainingModes?: Record<string, DayTrainingMode>;
  chatSessions?: AIChatSession[];
  chatMessages?: ChatMessage[];
}
