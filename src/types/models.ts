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
  type: 'day' | 'meal' | 'dish';
  date: string;
  mealType?: MealType;
  dishGroupId?: string;
  title: string;
  contextMarkdown: string;
}

export interface DraftDishGroup {
  id: string;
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

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  modelUsed?: string;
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
  existingDuplicateId?: string | null; // 若与厨房现有食材同名/重名，默认指向现有 ID 以便覆盖更新去重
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
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  ingredients: Ingredient[];
  recipes: SavedRecipe[];
  dishGroups: DishGroup[];
}
