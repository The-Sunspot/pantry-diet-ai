import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import * as Sharing from 'expo-sharing';
import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import {
  AIChatSession,
  AIProviderConfig,
  AIRoutingConfig,
  BodyProfile,
  BodyWeightRecord,
  ChatMessage,
  ChatToolCallRecord,
  DailyMacroHistoryPoint,
  DayMealMutationOp,
  DayTrainingMode,
  DishGroup,
  FullBackupPayload,
  Ingredient,
  IngredientCategory,
  IngredientSourceType,
  LocalUsageSummary,
  MealItemRecord,
  MealType,
  QuickMemoItem,
  RemoteModelMeta,
  SavedRecipe,
  TrashedItem,
  UserGoals,
  WeightRecordSource,
} from '../types/models';
import {
  decryptApiKeyFromBackup,
  encryptApiKeyForBackup,
} from '../utils/backupCipher';
import { computeMacrosForGrams, formatDateKey, generateId } from '../utils/nutrition';
import {
  DEFAULT_AI_PROVIDERS,
  DEFAULT_AI_ROUTING,
  DEFAULT_BODY_PROFILE,
  DEFAULT_USER_GOALS,
  SEED_INGREDIENTS,
  SEED_RECIPES,
} from './seedData';

const DB_NAME = 'pantry_diet_v1.db';
export const TRASH_RETENTION_DAYS = 3;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

let dbInstance: SQLite.SQLiteDatabase | null = null;
let dbInitPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (dbInstance) return dbInstance;
  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      const opened = await SQLite.openDatabaseAsync(DB_NAME);
      await migrateAndSeed(opened);
      dbInstance = opened;
      return opened;
    })().catch((err) => {
      dbInitPromise = null;
      throw err;
    });
  }
  return dbInitPromise;
}

const LEGACY_DEPRECATED_MODELS = new Set([
  'google/gemini-2.5-flash',
  'google/gemini-2.5-pro',
  'openai/gpt-4o-mini',
  'openai/gpt-4o',
  'anthropic/claude-3.7-sonnet',
]);

async function ensureColumnExists(
  db: SQLite.SQLiteDatabase,
  tableName: string,
  columnName: string,
  columnDef: string
): Promise<void> {
  const cols = await db.getAllAsync<{ name: string }>(
    `PRAGMA table_info(${tableName})`
  );
  if (!cols.some((c) => c.name === columnName)) {
    try {
      await db.execAsync(
        `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`
      );
    } catch (err: any) {
      if (!String(err?.message || '').toLowerCase().includes('duplicate column')) {
        throw err;
      }
    }
  }
}

async function migrateAndSeed(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS kv_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ingredients (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      brand_or_note TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'other',
      unit_label TEXT NOT NULL DEFAULT 'g',
      default_grams REAL NOT NULL DEFAULT 100,
      calories_per_100 REAL NOT NULL DEFAULT 0,
      protein_per_100 REAL NOT NULL DEFAULT 0,
      fat_per_100 REAL NOT NULL DEFAULT 0,
      carbs_per_100 REAL NOT NULL DEFAULT 0,
      sodium_per_100 REAL NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT 'manual',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      usage_count INTEGER NOT NULL DEFAULT 0,
      image_uri TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recipes (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      items_json TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dish_groups (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT NOT NULL,
      meal_type TEXT NOT NULL,
      name TEXT NOT NULL,
      is_single_item INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_dish_groups_date ON dish_groups(date);

    CREATE TABLE IF NOT EXISTS meal_items (
      id TEXT PRIMARY KEY NOT NULL,
      group_id TEXT NOT NULL,
      ingredient_id TEXT,
      ingredient_name TEXT NOT NULL,
      grams REAL NOT NULL,
      unit_label TEXT NOT NULL DEFAULT 'g',
      calories REAL NOT NULL DEFAULT 0,
      protein REAL NOT NULL DEFAULT 0,
      fat REAL NOT NULL DEFAULT 0,
      carbs REAL NOT NULL DEFAULT 0,
      sodium REAL NOT NULL DEFAULT 0,
      calories_per_100 REAL NOT NULL DEFAULT 0,
      protein_per_100 REAL NOT NULL DEFAULT 0,
      fat_per_100 REAL NOT NULL DEFAULT 0,
      carbs_per_100 REAL NOT NULL DEFAULT 0,
      sodium_per_100 REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (group_id) REFERENCES dish_groups(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_meal_items_group ON meal_items(group_id);

    CREATE TABLE IF NOT EXISTS api_usage_logs (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      model TEXT NOT NULL,
      task_type TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_usage_date ON api_usage_logs(date);

    CREATE TABLE IF NOT EXISTS quick_memos (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT NOT NULL,
      time_label TEXT NOT NULL,
      content TEXT NOT NULL,
      is_converted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_quick_memos_date ON quick_memos(date);

    CREATE TABLE IF NOT EXISTS weight_logs (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT NOT NULL,
      measured_at TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      body_fat_pct REAL,
      bmi REAL,
      fat_free_mass_kg REAL,
      skeletal_muscle_kg REAL,
      water_pct REAL,
      impedance_ohm REAL,
      bmr_kcal REAL,
      source TEXT NOT NULL DEFAULT 'manual',
      note TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_weight_logs_date ON weight_logs(date);

    CREATE TABLE IF NOT EXISTS day_training_modes (
      date TEXT PRIMARY KEY NOT NULL,
      mode TEXT NOT NULL DEFAULT 'rest'
    );

    CREATE TABLE IF NOT EXISTS ai_chat_sessions (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      preview_text TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON ai_chat_sessions(updated_at);

    CREATE TABLE IF NOT EXISTS ai_chat_messages (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      model_used TEXT,
      tool_calls_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES ai_chat_sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON ai_chat_messages(session_id);
  `);

  // 为已有数据库平滑补齐回收站 deleted_at 字段
  await ensureColumnExists(db, 'ingredients', 'deleted_at', 'TEXT');
  await ensureColumnExists(db, 'recipes', 'deleted_at', 'TEXT');

  // 启动时自动清理超过 3 天未管的回收站数据
  await purgeExpiredTrashInternal(db);

  const seededRow = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM kv_settings WHERE key = 'initialized_v1'`
  );

  if (!seededRow) {
    for (const ing of SEED_INGREDIENTS) {
      await upsertIngredientInternal(db, ing);
    }
    for (const rec of SEED_RECIPES) {
      await upsertRecipeInternal(db, rec);
    }
    await setKvInternal(db, 'user_goals', DEFAULT_USER_GOALS);
    await setKvInternal(db, 'ai_providers', DEFAULT_AI_PROVIDERS);
    await setKvInternal(db, 'ai_routing', DEFAULT_AI_ROUTING);
    await setKvInternal(db, 'initialized_v1', true);
    await setKvInternal(db, 'migrated_models_2026_12_v2', true);
    return;
  }

  const migratedV2 = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM kv_settings WHERE key = 'migrated_models_2026_12_v2'`
  );

  if (!migratedV2) {
    const existingProviders = await getKvInternal<AIProviderConfig[]>(
      db,
      'ai_providers',
      DEFAULT_AI_PROVIDERS
    );
    const cleanedProviders = existingProviders.map((p) => {
      if (p.id === 'openrouter') {
        return {
          ...p,
          name: 'OpenRouter',
          models: DEFAULT_AI_PROVIDERS[0].models,
        };
      }
      return {
        ...p,
        models: p.models
          .filter((m) => !LEGACY_DEPRECATED_MODELS.has(m))
          .slice(0, 12),
      };
    });
    await setKvInternal(db, 'ai_providers', cleanedProviders);

    const existingRouting = await getKvInternal<Partial<AIRoutingConfig>>(
      db,
      'ai_routing',
      DEFAULT_AI_ROUTING
    );
    const nextRouting: AIRoutingConfig = {
      fallback: existingRouting.fallback || DEFAULT_AI_ROUTING.fallback,
      vision:
        !existingRouting.vision ||
        LEGACY_DEPRECATED_MODELS.has(existingRouting.vision.model)
          ? DEFAULT_AI_ROUTING.vision
          : existingRouting.vision,
      fastParse:
        !existingRouting.fastParse ||
        LEGACY_DEPRECATED_MODELS.has(existingRouting.fastParse.model)
          ? DEFAULT_AI_ROUTING.fastParse
          : existingRouting.fastParse,
      deepAnalysis:
        !existingRouting.deepAnalysis ||
        LEGACY_DEPRECATED_MODELS.has(existingRouting.deepAnalysis.model)
          ? DEFAULT_AI_ROUTING.deepAnalysis
          : existingRouting.deepAnalysis,
      stt: existingRouting.stt || DEFAULT_AI_ROUTING.stt,
    };
    await setKvInternal(db, 'ai_routing', nextRouting);
    await setKvInternal(db, 'migrated_models_2026_12_v2', true);
  }
}

async function purgeExpiredTrashInternal(
  db: SQLite.SQLiteDatabase
): Promise<void> {
  const cutoffIso = new Date(Date.now() - TRASH_RETENTION_MS).toISOString();
  await db.runAsync(
    `DELETE FROM ingredients WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
    cutoffIso
  );
  await db.runAsync(
    `DELETE FROM recipes WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
    cutoffIso
  );
}

export async function purgeExpiredTrash(): Promise<void> {
  const db = await getDb();
  await purgeExpiredTrashInternal(db);
}

async function setKvInternal(
  db: SQLite.SQLiteDatabase,
  key: string,
  val: unknown
): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?)`,
    key,
    JSON.stringify(val)
  );
}

async function getKvInternal<T>(
  db: SQLite.SQLiteDatabase,
  key: string,
  fallback: T
): Promise<T> {
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM kv_settings WHERE key = ?`,
    key
  );
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

// ==================== API Keys (SecureStore / Fallback) ====================

function keySlotName(providerId: string): string {
  return `pantry_ai_key_${providerId.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
}

export async function saveProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<void> {
  const slot = keySlotName(providerId);
  const trimmed = apiKey.trim();
  if (Platform.OS === 'web') {
    const db = await getDb();
    await setKvInternal(db, slot, trimmed);
    return;
  }
  if (!trimmed) {
    await SecureStore.deleteItemAsync(slot);
  } else {
    await SecureStore.setItemAsync(slot, trimmed);
  }
}

export async function getProviderApiKey(providerId: string): Promise<string> {
  const slot = keySlotName(providerId);
  if (Platform.OS === 'web') {
    const db = await getDb();
    return getKvInternal<string>(db, slot, '');
  }
  try {
    const val = await SecureStore.getItemAsync(slot);
    return val || '';
  } catch {
    return '';
  }
}

// ==================== Remote Catalog Cache & Usage Logs ====================

export async function saveCachedRemoteCatalog(
  providerId: string,
  catalog: RemoteModelMeta[]
): Promise<void> {
  const db = await getDb();
  await setKvInternal(db, `remote_catalog_${providerId}`, catalog);
}

export async function loadCachedRemoteCatalog(
  providerId: string
): Promise<RemoteModelMeta[]> {
  const db = await getDb();
  return getKvInternal<RemoteModelMeta[]>(db, `remote_catalog_${providerId}`, []);
}

export async function recordApiUsageLog(input: {
  providerId: string;
  model: string;
  taskType: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
}): Promise<void> {
  const db = await getDb();
  const now = new Date();
  await db.runAsync(
    `INSERT INTO api_usage_logs (
      id, date, provider_id, model, task_type,
      prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    generateId('usg'),
    formatDateKey(now),
    input.providerId,
    input.model,
    input.taskType,
    Math.max(0, Math.round(input.promptTokens || 0)),
    Math.max(0, Math.round(input.completionTokens || 0)),
    Math.max(0, Math.round(input.totalTokens || 0)),
    Math.max(0, Number(input.costUsd) || 0),
    now.toISOString()
  );
}

export async function getLocalUsageSummary(): Promise<LocalUsageSummary> {
  const db = await getDb();
  const today = formatDateKey(new Date());

  const totals = await db.getFirstAsync<{
    calls: number;
    pt: number;
    ct: number;
    tt: number;
    cost: number;
  }>(
    `SELECT
      COUNT(*) AS calls,
      COALESCE(SUM(prompt_tokens), 0) AS pt,
      COALESCE(SUM(completion_tokens), 0) AS ct,
      COALESCE(SUM(total_tokens), 0) AS tt,
      COALESCE(SUM(cost_usd), 0) AS cost
     FROM api_usage_logs`
  );

  const todayRow = await db.getFirstAsync<{ tt: number; cost: number }>(
    `SELECT
      COALESCE(SUM(total_tokens), 0) AS tt,
      COALESCE(SUM(cost_usd), 0) AS cost
     FROM api_usage_logs
     WHERE date = ?`,
    today
  );

  const modelRows = await db.getAllAsync<{
    provider_id: string;
    model: string;
    calls: number;
    tt: number;
    cost: number;
  }>(
    `SELECT
      provider_id,
      model,
      COUNT(*) AS calls,
      COALESCE(SUM(total_tokens), 0) AS tt,
      COALESCE(SUM(cost_usd), 0) AS cost
     FROM api_usage_logs
     GROUP BY provider_id, model
     ORDER BY tt DESC
     LIMIT 12`
  );

  return {
    totalCalls: totals?.calls || 0,
    totalPromptTokens: totals?.pt || 0,
    totalCompletionTokens: totals?.ct || 0,
    totalTokens: totals?.tt || 0,
    totalEstimatedCostUsd: totals?.cost || 0,
    todayTokens: todayRow?.tt || 0,
    todayCostUsd: todayRow?.cost || 0,
    byModel: modelRows.map((r) => ({
      providerId: r.provider_id,
      model: r.model,
      calls: r.calls,
      totalTokens: r.tt,
      costUsd: r.cost,
    })),
  };
}

export async function clearLocalUsageLogs(): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM api_usage_logs`);
}

// ==================== Settings CRUD ====================

export async function loadUserGoals(): Promise<UserGoals> {
  const db = await getDb();
  return getKvInternal(db, 'user_goals', DEFAULT_USER_GOALS);
}

export async function saveUserGoals(goals: UserGoals): Promise<void> {
  const db = await getDb();
  await setKvInternal(db, 'user_goals', goals);
}

export async function loadAIProviders(): Promise<AIProviderConfig[]> {
  const db = await getDb();
  return getKvInternal(db, 'ai_providers', DEFAULT_AI_PROVIDERS);
}

export async function saveAIProviders(
  providers: AIProviderConfig[]
): Promise<void> {
  const db = await getDb();
  await setKvInternal(db, 'ai_providers', providers);
}

export async function loadAIRouting(): Promise<AIRoutingConfig> {
  const db = await getDb();
  const loaded = await getKvInternal<AIRoutingConfig>(
    db,
    'ai_routing',
    DEFAULT_AI_ROUTING
  );
  return {
    ...DEFAULT_AI_ROUTING,
    ...loaded,
    fallback: loaded.fallback || DEFAULT_AI_ROUTING.fallback,
  };
}

export async function saveAIRouting(routing: AIRoutingConfig): Promise<void> {
  const db = await getDb();
  await setKvInternal(db, 'ai_routing', routing);
}

// ==================== Ingredients (My Kitchen) & Recycle Bin CRUD ====================

interface IngredientRow {
  id: string;
  name: string;
  brand_or_note: string;
  category: string;
  unit_label: string;
  default_grams: number;
  calories_per_100: number;
  protein_per_100: number;
  fat_per_100: number;
  carbs_per_100: number;
  sodium_per_100: number;
  source_type: string;
  is_pinned: number;
  usage_count: number;
  image_uri: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapIngredientRow(r: IngredientRow): Ingredient {
  return {
    id: r.id,
    name: r.name,
    brandOrNote: r.brand_or_note,
    category: (r.category as IngredientCategory) || 'other',
    unitLabel: r.unit_label === 'ml' ? 'ml' : 'g',
    defaultGrams: r.default_grams,
    caloriesPer100: r.calories_per_100,
    proteinPer100: r.protein_per_100,
    fatPer100: r.fat_per_100,
    carbsPer100: r.carbs_per_100,
    sodiumPer100: r.sodium_per_100,
    sourceType: (r.source_type as IngredientSourceType) || 'manual',
    isPinned: Boolean(r.is_pinned),
    usageCount: r.usage_count,
    imageUri: r.image_uri,
    deletedAt: r.deleted_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

async function upsertIngredientInternal(
  db: SQLite.SQLiteDatabase,
  ing: Ingredient
): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO ingredients (
      id, name, brand_or_note, category, unit_label, default_grams,
      calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100,
      source_type, is_pinned, usage_count, image_uri, deleted_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ing.id,
    ing.name.trim(),
    ing.brandOrNote.trim(),
    ing.category,
    ing.unitLabel,
    ing.defaultGrams,
    ing.caloriesPer100,
    ing.proteinPer100,
    ing.fatPer100,
    ing.carbsPer100,
    ing.sodiumPer100,
    ing.sourceType,
    ing.isPinned ? 1 : 0,
    ing.usageCount,
    ing.imageUri ?? null,
    ing.deletedAt ?? null,
    ing.createdAt,
    ing.updatedAt
  );
}

export async function listIngredients(): Promise<Ingredient[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<IngredientRow>(
    `SELECT * FROM ingredients
     WHERE deleted_at IS NULL
     ORDER BY is_pinned DESC, updated_at DESC, usage_count DESC`
  );
  return rows.map(mapIngredientRow);
}

export async function restoreIngredientExact(ing: Ingredient): Promise<void> {
  const db = await getDb();
  await upsertIngredientInternal(db, { ...ing, deletedAt: null });
}

export async function saveIngredient(
  input: Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
  }
): Promise<Ingredient> {
  const db = await getDb();
  const now = new Date().toISOString();
  const full: Ingredient = {
    ...input,
    id: input.id || generateId('ing'),
    deletedAt: null,
    createdAt: input.createdAt || now,
    updatedAt: now,
  };
  await upsertIngredientInternal(db, full);
  return full;
}

export async function saveIngredientsBatch(
  inputs: (Omit<Ingredient, 'id' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
  })[]
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  for (const input of inputs) {
    const full: Ingredient = {
      ...input,
      id: input.id || generateId('ing'),
      deletedAt: null,
      createdAt: input.createdAt || now,
      updatedAt: now,
    };
    await upsertIngredientInternal(db, full);
  }
}

export async function toggleIngredientPin(
  id: string,
  isPinned: boolean
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE ingredients SET is_pinned = ?, updated_at = ? WHERE id = ?`,
    isPinned ? 1 : 0,
    new Date().toISOString(),
    id
  );
}

/** 软删除至回收站（默认保留 3 天后自动清空） */
export async function deleteIngredient(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE ingredients SET deleted_at = ? WHERE id = ?`,
    new Date().toISOString(),
    id
  );
}

// ==================== Saved Recipes CRUD ====================

interface RecipeRow {
  id: string;
  name: string;
  note: string;
  items_json: string;
  usage_count: number;
  deleted_at: string | null;
  updated_at: string;
}

function mapRecipeRow(r: RecipeRow): SavedRecipe {
  return {
    id: r.id,
    name: r.name,
    note: r.note,
    items: JSON.parse(r.items_json || '[]'),
    usageCount: r.usage_count,
    deletedAt: r.deleted_at,
    updatedAt: r.updated_at,
  };
}

async function upsertRecipeInternal(
  db: SQLite.SQLiteDatabase,
  rec: SavedRecipe
): Promise<void> {
  await db.runAsync(
    `INSERT OR REPLACE INTO recipes (id, name, note, items_json, usage_count, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    rec.id,
    rec.name.trim(),
    rec.note.trim(),
    JSON.stringify(rec.items),
    rec.usageCount,
    rec.deletedAt ?? null,
    rec.updatedAt
  );
}

export async function restoreRecipeExact(rec: SavedRecipe): Promise<void> {
  const db = await getDb();
  await upsertRecipeInternal(db, { ...rec, deletedAt: null });
}

export async function listSavedRecipes(): Promise<SavedRecipe[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<RecipeRow>(
    `SELECT * FROM recipes
     WHERE deleted_at IS NULL
     ORDER BY usage_count DESC, updated_at DESC`
  );
  return rows.map(mapRecipeRow);
}

export async function saveRecipeTemplate(
  input: Omit<SavedRecipe, 'id' | 'updatedAt' | 'usageCount'> & {
    id?: string;
    usageCount?: number;
  }
): Promise<SavedRecipe> {
  const db = await getDb();
  const rec: SavedRecipe = {
    id: input.id || generateId('rec'),
    name: input.name,
    note: input.note,
    items: input.items,
    usageCount: input.usageCount ?? 1,
    deletedAt: null,
    updatedAt: new Date().toISOString(),
  };
  await upsertRecipeInternal(db, rec);
  return rec;
}

/** 软删除至回收站（默认保留 3 天后自动清空） */
export async function deleteSavedRecipe(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE recipes SET deleted_at = ? WHERE id = ?`,
    new Date().toISOString(),
    id
  );
}

// ==================== Recycle Bin (回收站) Operations ====================

export async function listTrashedItems(): Promise<TrashedItem[]> {
  const db = await getDb();
  await purgeExpiredTrashInternal(db);

  const [ingRows, recRows] = await Promise.all([
    db.getAllAsync<IngredientRow>(
      `SELECT * FROM ingredients WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`
    ),
    db.getAllAsync<RecipeRow>(
      `SELECT * FROM recipes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`
    ),
  ]);

  const combined: TrashedItem[] = [
    ...ingRows.map(
      (r): TrashedItem => ({
        kind: 'ingredient',
        item: mapIngredientRow(r),
        deletedAt: r.deleted_at!,
      })
    ),
    ...recRows.map(
      (r): TrashedItem => ({
        kind: 'recipe',
        item: mapRecipeRow(r),
        deletedAt: r.deleted_at!,
      })
    ),
  ];

  combined.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  return combined;
}

export async function restoreTrashedEntry(
  kind: 'ingredient' | 'recipe',
  id: string
): Promise<void> {
  const db = await getDb();
  if (kind === 'ingredient') {
    await db.runAsync(
      `UPDATE ingredients SET deleted_at = NULL, updated_at = ? WHERE id = ?`,
      new Date().toISOString(),
      id
    );
  } else {
    await db.runAsync(
      `UPDATE recipes SET deleted_at = NULL, updated_at = ? WHERE id = ?`,
      new Date().toISOString(),
      id
    );
  }
}

export async function hardDeleteTrashedEntry(
  kind: 'ingredient' | 'recipe',
  id: string
): Promise<void> {
  const db = await getDb();
  if (kind === 'ingredient') {
    await db.runAsync(`DELETE FROM ingredients WHERE id = ?`, id);
  } else {
    await db.runAsync(`DELETE FROM recipes WHERE id = ?`, id);
  }
}

export async function emptyAllTrash(): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM ingredients WHERE deleted_at IS NOT NULL`);
  await db.runAsync(`DELETE FROM recipes WHERE deleted_at IS NOT NULL`);
}

// ==================== Daily Meal Logs CRUD ====================

interface DishGroupRow {
  id: string;
  date: string;
  meal_type: string;
  name: string;
  is_single_item: number;
  note: string;
  created_at: string;
}

interface MealItemRow {
  id: string;
  group_id: string;
  ingredient_id: string | null;
  ingredient_name: string;
  grams: number;
  unit_label: string;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  sodium: number;
  calories_per_100: number;
  protein_per_100: number;
  fat_per_100: number;
  carbs_per_100: number;
  sodium_per_100: number;
}

function mapMealItemRow(r: MealItemRow): MealItemRecord {
  return {
    id: r.id,
    groupId: r.group_id,
    ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name,
    grams: r.grams,
    unitLabel: r.unit_label === 'ml' ? 'ml' : 'g',
    calories: r.calories,
    protein: r.protein,
    fat: r.fat,
    carbs: r.carbs,
    sodium: r.sodium,
    caloriesPer100: r.calories_per_100,
    proteinPer100: r.protein_per_100,
    fatPer100: r.fat_per_100,
    carbsPer100: r.carbs_per_100,
    sodiumPer100: r.sodium_per_100,
  };
}

export async function getDishGroupsByDate(dateStr: string): Promise<DishGroup[]> {
  const db = await getDb();
  const groupRows = await db.getAllAsync<DishGroupRow>(
    `SELECT * FROM dish_groups WHERE date = ? ORDER BY created_at ASC`,
    dateStr
  );
  if (groupRows.length === 0) return [];

  const placeholders = groupRows.map(() => '?').join(',');
  const groupIds = groupRows.map((g) => g.id);
  const itemRows = await db.getAllAsync<MealItemRow>(
    `SELECT * FROM meal_items WHERE group_id IN (${placeholders})`,
    ...groupIds
  );

  const itemsByGroup = new Map<string, MealItemRecord[]>();
  for (const ir of itemRows) {
    const list = itemsByGroup.get(ir.group_id) || [];
    list.push(mapMealItemRow(ir));
    itemsByGroup.set(ir.group_id, list);
  }

  return groupRows.map((gr) => ({
    id: gr.id,
    date: gr.date,
    mealType: gr.meal_type as MealType,
    name: gr.name,
    isSingleItem: Boolean(gr.is_single_item),
    note: gr.note,
    createdAt: gr.created_at,
    items: itemsByGroup.get(gr.id) || [],
  }));
}

export async function getMonthCalorieMap(
  year: number,
  monthZeroIndexed: number
): Promise<Record<string, number>> {
  const db = await getDb();
  const prefix = `${year}-${String(monthZeroIndexed + 1).padStart(2, '0')}-%`;
  const rows = await db.getAllAsync<{ date: string; total_cal: number }>(
    `SELECT g.date AS date, COALESCE(SUM(i.calories), 0) AS total_cal
     FROM dish_groups g
     LEFT JOIN meal_items i ON i.group_id = g.id
     WHERE g.date LIKE ?
     GROUP BY g.date`,
    prefix
  );
  const map: Record<string, number> = {};
  for (const r of rows) {
    map[r.date] = Math.round(r.total_cal);
  }
  return map;
}

export interface AddDishGroupInput {
  date: string;
  mealType: MealType;
  name: string;
  isSingleItem: boolean;
  note?: string;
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
}

export async function addDishGroupsBatch(
  inputs: AddDishGroupInput[]
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();

  for (const groupInput of inputs) {
    if (groupInput.items.length === 0) continue;
    const groupId = generateId('grp');
    await db.runAsync(
      `INSERT INTO dish_groups (id, date, meal_type, name, is_single_item, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      groupId,
      groupInput.date,
      groupInput.mealType,
      groupInput.name.trim() || groupInput.items[0].ingredientName,
      groupInput.isSingleItem ? 1 : 0,
      (groupInput.note || '').trim(),
      now
    );

    for (const it of groupInput.items) {
      const macros = computeMacrosForGrams(it.grams, it);
      await db.runAsync(
        `INSERT INTO meal_items (
          id, group_id, ingredient_id, ingredient_name, grams, unit_label,
          calories, protein, fat, carbs, sodium,
          calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        generateId('itm'),
        groupId,
        it.ingredientId,
        it.ingredientName.trim(),
        it.grams,
        it.unitLabel,
        macros.calories,
        macros.protein,
        macros.fat,
        macros.carbs,
        macros.sodium,
        it.caloriesPer100,
        it.proteinPer100,
        it.fatPer100,
        it.carbsPer100,
        it.sodiumPer100
      );

      if (it.ingredientId) {
        await db.runAsync(
          `UPDATE ingredients SET usage_count = usage_count + 1 WHERE id = ?`,
          it.ingredientId
        );
      }
    }
  }
}

export async function updateMealItemGrams(
  itemId: string,
  newGrams: number
): Promise<void> {
  const db = await getDb();
  const row = await db.getFirstAsync<MealItemRow>(
    `SELECT * FROM meal_items WHERE id = ?`,
    itemId
  );
  if (!row) return;
  const macros = computeMacrosForGrams(newGrams, {
    caloriesPer100: row.calories_per_100,
    proteinPer100: row.protein_per_100,
    fatPer100: row.fat_per_100,
    carbsPer100: row.carbs_per_100,
    sodiumPer100: row.sodium_per_100,
  });
  await db.runAsync(
    `UPDATE meal_items
     SET grams = ?, calories = ?, protein = ?, fat = ?, carbs = ?, sodium = ?
     WHERE id = ?`,
    newGrams,
    macros.calories,
    macros.protein,
    macros.fat,
    macros.carbs,
    macros.sodium,
    itemId
  );
}

export async function deleteMealItem(itemId: string): Promise<void> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ group_id: string }>(
    `SELECT group_id FROM meal_items WHERE id = ?`,
    itemId
  );
  await db.runAsync(`DELETE FROM meal_items WHERE id = ?`, itemId);
  if (row) {
    const remaining = await db.getFirstAsync<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM meal_items WHERE group_id = ?`,
      row.group_id
    );
    if (!remaining || remaining.cnt === 0) {
      await db.runAsync(`DELETE FROM dish_groups WHERE id = ?`, row.group_id);
    }
  }
}

export async function deleteDishGroup(groupId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM meal_items WHERE group_id = ?`, groupId);
  await db.runAsync(`DELETE FROM dish_groups WHERE id = ?`, groupId);
}

export interface UpdateDishGroupFullPayload {
  name: string;
  mealType: MealType;
  note?: string;
  isSingleItem?: boolean;
  items: {
    id?: string;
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
}

export async function updateDishGroupFull(
  groupId: string,
  payload: UpdateDishGroupFullPayload
): Promise<void> {
  const db = await getDb();
  const validItems = payload.items.filter(
    (it) => it.ingredientName.trim().length > 0 && it.grams > 0
  );

  if (validItems.length === 0) {
    await deleteDishGroup(groupId);
    return;
  }

  const isSingle =
    payload.isSingleItem !== undefined
      ? payload.isSingleItem && validItems.length === 1
      : validItems.length === 1;

  await db.runAsync(
    `UPDATE dish_groups
     SET name = ?, meal_type = ?, is_single_item = ?, note = ?
     WHERE id = ?`,
    payload.name.trim() || validItems[0].ingredientName.trim(),
    payload.mealType,
    isSingle ? 1 : 0,
    (payload.note || '').trim(),
    groupId
  );

  await db.runAsync(`DELETE FROM meal_items WHERE group_id = ?`, groupId);

  for (const it of validItems) {
    const macros = computeMacrosForGrams(it.grams, it);
    await db.runAsync(
      `INSERT INTO meal_items (
        id, group_id, ingredient_id, ingredient_name, grams, unit_label,
        calories, protein, fat, carbs, sodium,
        calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      it.id || generateId('itm'),
      groupId,
      it.ingredientId,
      it.ingredientName.trim(),
      it.grams,
      it.unitLabel,
      macros.calories,
      macros.protein,
      macros.fat,
      macros.carbs,
      macros.sodium,
      it.caloriesPer100,
      it.proteinPer100,
      it.fatPer100,
      it.carbsPer100,
      it.sodiumPer100
    );
  }
}

export async function applyDayMealMutations(
  dateStr: string,
  mutations: DayMealMutationOp[]
): Promise<void> {
  const db = await getDb();
  for (const m of mutations) {
    if (m.op === 'update_item_grams') {
      if (m.newGrams <= 0) {
        await deleteMealItem(m.itemId);
      } else {
        await updateMealItemGrams(m.itemId, m.newGrams);
      }
    } else if (m.op === 'delete_item') {
      await deleteMealItem(m.itemId);
    } else if (m.op === 'delete_group') {
      await deleteDishGroup(m.groupId);
    } else if (m.op === 'rename_group') {
      if (m.newMealType) {
        await db.runAsync(
          `UPDATE dish_groups SET name = ?, meal_type = ? WHERE id = ?`,
          m.newName.trim(),
          m.newMealType,
          m.groupId
        );
      } else {
        await db.runAsync(
          `UPDATE dish_groups SET name = ? WHERE id = ?`,
          m.newName.trim(),
          m.groupId
        );
      }
    } else if (m.op === 'add_item_to_group') {
      const grpExists = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM dish_groups WHERE id = ?`,
        m.groupId
      );
      if (grpExists && m.grams > 0) {
        const macros = computeMacrosForGrams(m.grams, m);
        await db.runAsync(
          `INSERT INTO meal_items (
            id, group_id, ingredient_id, ingredient_name, grams, unit_label,
            calories, protein, fat, carbs, sodium,
            calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          generateId('itm'),
          m.groupId,
          m.ingredientId,
          m.ingredientName.trim(),
          m.grams,
          m.unitLabel,
          macros.calories,
          macros.protein,
          macros.fat,
          macros.carbs,
          macros.sodium,
          m.caloriesPer100,
          m.proteinPer100,
          m.fatPer100,
          m.carbsPer100,
          m.sodiumPer100
        );
        // 加入第 2 项配料后自动升级为多配料菜品组
        await db.runAsync(
          `UPDATE dish_groups SET is_single_item = 0 WHERE id = ?`,
          m.groupId
        );
      }
    } else if (m.op === 'add_new_group') {
      await addDishGroupsBatch([
        {
          date: dateStr,
          mealType: m.mealType,
          name: m.name,
          isSingleItem: m.isSingleItem,
          items: m.items,
        },
      ]);
    }
  }
}

export async function replaceDayDishGroupsSnapshot(
  dateStr: string,
  snapshot: DishGroup[]
): Promise<void> {
  const db = await getDb();
  const existing = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM dish_groups WHERE date = ?`,
    dateStr
  );
  for (const g of existing) {
    await db.runAsync(`DELETE FROM meal_items WHERE group_id = ?`, g.id);
  }
  await db.runAsync(`DELETE FROM dish_groups WHERE date = ?`, dateStr);

  for (const grp of snapshot) {
    await db.runAsync(
      `INSERT INTO dish_groups (id, date, meal_type, name, is_single_item, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      grp.id,
      dateStr,
      grp.mealType,
      grp.name,
      grp.isSingleItem ? 1 : 0,
      grp.note || '',
      grp.createdAt
    );
    for (const it of grp.items) {
      await db.runAsync(
        `INSERT INTO meal_items (
          id, group_id, ingredient_id, ingredient_name, grams, unit_label,
          calories, protein, fat, carbs, sodium,
          calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        it.id,
        grp.id,
        it.ingredientId,
        it.ingredientName,
        it.grams,
        it.unitLabel,
        it.calories,
        it.protein,
        it.fat,
        it.carbs,
        it.sodium,
        it.caloriesPer100,
        it.proteinPer100,
        it.fatPer100,
        it.carbsPer100,
        it.sodiumPer100
      );
    }
  }
}

// ==================== Quick Memos (随手备忘录) CRUD ====================

interface QuickMemoRow {
  id: string;
  date: string;
  time_label: string;
  content: string;
  is_converted: number;
  created_at: string;
  updated_at: string;
}

function mapMemoRow(r: QuickMemoRow): QuickMemoItem {
  return {
    id: r.id,
    date: r.date,
    timeLabel: r.time_label,
    content: r.content,
    isConverted: Boolean(r.is_converted),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listQuickMemosByDate(
  dateStr: string
): Promise<QuickMemoItem[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<QuickMemoRow>(
    `SELECT * FROM quick_memos WHERE date = ? ORDER BY created_at ASC`,
    dateStr
  );
  return rows.map(mapMemoRow);
}

export async function addQuickMemo(
  dateStr: string,
  content: string
): Promise<QuickMemoItem> {
  const db = await getDb();
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const item: QuickMemoItem = {
    id: generateId('memo'),
    date: dateStr,
    timeLabel: `${hh}:${mm}`,
    content: content.trim(),
    isConverted: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await db.runAsync(
    `INSERT INTO quick_memos (id, date, time_label, content, is_converted, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
    item.id,
    item.date,
    item.timeLabel,
    item.content,
    item.createdAt,
    item.updatedAt
  );
  return item;
}

export async function updateQuickMemoContent(
  id: string,
  content: string
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE quick_memos SET content = ?, updated_at = ? WHERE id = ?`,
    content.trim(),
    new Date().toISOString(),
    id
  );
}

export async function markQuickMemosConverted(
  ids: string[],
  isConverted: boolean
): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const placeholders = ids.map(() => '?').join(',');
  await db.runAsync(
    `UPDATE quick_memos SET is_converted = ?, updated_at = ? WHERE id IN (${placeholders})`,
    isConverted ? 1 : 0,
    new Date().toISOString(),
    ...ids
  );
}

export async function deleteQuickMemo(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM quick_memos WHERE id = ?`, id);
}

// ==================== Body Profile, Weight Logs & Training Modes ====================

export async function loadBodyProfile(): Promise<BodyProfile> {
  const db = await getDb();
  const stored = await getKvInternal<Partial<BodyProfile>>(
    db,
    'body_profile',
    DEFAULT_BODY_PROFILE
  );
  return {
    ...DEFAULT_BODY_PROFILE,
    ...stored,
  };
}

export async function saveBodyProfile(profile: BodyProfile): Promise<void> {
  const db = await getDb();
  await setKvInternal(db, 'body_profile', profile);
}

interface WeightLogRow {
  id: string;
  date: string;
  measured_at: string;
  weight_kg: number;
  body_fat_pct: number | null;
  bmi: number | null;
  fat_free_mass_kg: number | null;
  skeletal_muscle_kg: number | null;
  water_pct: number | null;
  impedance_ohm: number | null;
  bmr_kcal: number | null;
  source: string;
  note: string;
}

function mapWeightRow(r: WeightLogRow): BodyWeightRecord {
  return {
    id: r.id,
    date: r.date,
    measuredAt: r.measured_at,
    weightKg: r.weight_kg,
    bodyFatPct: r.body_fat_pct,
    bmi: r.bmi,
    fatFreeMassKg: r.fat_free_mass_kg,
    skeletalMuscleKg: r.skeletal_muscle_kg,
    waterPct: r.water_pct,
    impedanceOhm: r.impedance_ohm,
    bmrKcal: r.bmr_kcal,
    source: (r.source as WeightRecordSource) || 'manual',
    note: r.note || '',
  };
}

export async function listWeightRecords(
  limit = 120
): Promise<BodyWeightRecord[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<WeightLogRow>(
    `SELECT * FROM weight_logs ORDER BY date DESC, measured_at DESC LIMIT ?`,
    limit
  );
  return rows.map(mapWeightRow);
}

export async function saveWeightRecord(
  input: Omit<BodyWeightRecord, 'id' | 'measuredAt'> & {
    id?: string;
    measuredAt?: string;
  }
): Promise<BodyWeightRecord> {
  const db = await getDb();
  const rec: BodyWeightRecord = {
    id: input.id || generateId('wlog'),
    date: input.date,
    measuredAt: input.measuredAt || new Date().toISOString(),
    weightKg: input.weightKg,
    bodyFatPct: input.bodyFatPct ?? null,
    bmi: input.bmi ?? null,
    fatFreeMassKg: input.fatFreeMassKg ?? null,
    skeletalMuscleKg: input.skeletalMuscleKg ?? null,
    waterPct: input.waterPct ?? null,
    impedanceOhm: input.impedanceOhm ?? null,
    bmrKcal: input.bmrKcal ?? null,
    source: input.source,
    note: input.note || '',
  };

  await db.runAsync(
    `INSERT OR REPLACE INTO weight_logs (
      id, date, measured_at, weight_kg, body_fat_pct, bmi,
      fat_free_mass_kg, skeletal_muscle_kg, water_pct, impedance_ohm,
      bmr_kcal, source, note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rec.id,
    rec.date,
    rec.measuredAt,
    rec.weightKg,
    rec.bodyFatPct,
    rec.bmi,
    rec.fatFreeMassKg,
    rec.skeletalMuscleKg,
    rec.waterPct,
    rec.impedanceOhm,
    rec.bmrKcal,
    rec.source,
    rec.note
  );
  return rec;
}

export async function deleteWeightRecord(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM weight_logs WHERE id = ?`, id);
}

export async function loadDayTrainingModesMap(): Promise<
  Record<string, DayTrainingMode>
> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ date: string; mode: string }>(
    `SELECT date, mode FROM day_training_modes`
  );
  const out: Record<string, DayTrainingMode> = {};
  for (const r of rows) {
    if (r.mode === 'workout' || r.mode === 'rest') {
      out[r.date] = r.mode;
    }
  }
  return out;
}

export async function setDayTrainingMode(
  dateStr: string,
  mode: DayTrainingMode
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO day_training_modes (date, mode) VALUES (?, ?)`,
    dateStr,
    mode
  );
}

export async function getRecentDailyMacroTotals(
  daysBack = 35
): Promise<DailyMacroHistoryPoint[]> {
  const db = await getDb();
  const cutoff = new Date(Date.now() - daysBack * 24 * 3600 * 1000);
  const cutoffStr = formatDateKey(cutoff);
  const rows = await db.getAllAsync<{
    date: string;
    calories: number;
    protein: number;
    fat: number;
    carbs: number;
    sodium: number;
  }>(
    `SELECT
       dg.date AS date,
       COALESCE(SUM(mi.calories), 0) AS calories,
       COALESCE(SUM(mi.protein), 0) AS protein,
       COALESCE(SUM(mi.fat), 0) AS fat,
       COALESCE(SUM(mi.carbs), 0) AS carbs,
       COALESCE(SUM(mi.sodium), 0) AS sodium
     FROM dish_groups dg
     LEFT JOIN meal_items mi ON mi.group_id = dg.id
     WHERE dg.date >= ?
     GROUP BY dg.date
     ORDER BY dg.date ASC`,
    cutoffStr
  );
  return rows.map((r) => ({
    date: r.date,
    calories: Math.round(r.calories || 0),
    protein: Math.round((r.protein || 0) * 10) / 10,
    fat: Math.round((r.fat || 0) * 10) / 10,
    carbs: Math.round((r.carbs || 0) * 10) / 10,
    sodium: Math.round(r.sodium || 0),
  }));
}

// ==================== AI Chat Sessions & Cross-Session Memory ====================

export async function getDishGroupsInDateRange(
  startDate: string,
  endDate: string
): Promise<DishGroup[]> {
  const db = await getDb();
  const groupRows = await db.getAllAsync<DishGroupRow>(
    `SELECT * FROM dish_groups
     WHERE date >= ? AND date <= ?
     ORDER BY date ASC, created_at ASC`,
    startDate,
    endDate
  );
  if (groupRows.length === 0) return [];

  const groupIds = groupRows.map((g) => g.id);
  const placeholders = groupIds.map(() => '?').join(',');
  const itemRows = await db.getAllAsync<MealItemRow>(
    `SELECT * FROM meal_items WHERE group_id IN (${placeholders})`,
    ...groupIds
  );

  const itemsByGroup = new Map<string, MealItemRecord[]>();
  for (const ir of itemRows) {
    const list = itemsByGroup.get(ir.group_id) || [];
    list.push(mapMealItemRow(ir));
    itemsByGroup.set(ir.group_id, list);
  }

  return groupRows.map((gr) => ({
    id: gr.id,
    date: gr.date,
    mealType: gr.meal_type as MealType,
    name: gr.name,
    isSingleItem: Boolean(gr.is_single_item),
    note: gr.note,
    createdAt: gr.created_at,
    items: itemsByGroup.get(gr.id) || [],
  }));
}

export async function listQuickMemosInDateRange(
  startDate: string,
  endDate: string,
  onlyUnconverted = false
): Promise<QuickMemoItem[]> {
  const db = await getDb();
  const sql = onlyUnconverted
    ? `SELECT * FROM quick_memos WHERE date >= ? AND date <= ? AND is_converted = 0 ORDER BY date ASC, created_at ASC`
    : `SELECT * FROM quick_memos WHERE date >= ? AND date <= ? ORDER BY date ASC, created_at ASC`;
  const rows = await db.getAllAsync<QuickMemoRow>(sql, startDate, endDate);
  return rows.map(mapMemoRow);
}

interface ChatSessionRow {
  id: string;
  title: string;
  preview_text: string;
  message_count: number;
  created_at: string;
  updated_at: string;
}

interface ChatMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  model_used: string | null;
  tool_calls_json: string | null;
  created_at: string;
}

function mapChatSessionRow(r: ChatSessionRow): AIChatSession {
  return {
    id: r.id,
    title: r.title,
    previewText: r.preview_text || '',
    messageCount: r.message_count || 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapChatMessageRow(r: ChatMessageRow): ChatMessage {
  let toolCalls: ChatToolCallRecord[] | undefined;
  if (r.tool_calls_json) {
    try {
      const parsed = JSON.parse(r.tool_calls_json);
      if (Array.isArray(parsed) && parsed.length > 0) {
        toolCalls = parsed;
      }
    } catch {
      // ignore
    }
  }
  return {
    id: r.id,
    sessionId: r.session_id,
    role: r.role === 'user' ? 'user' : 'assistant',
    content: r.content,
    modelUsed: r.model_used || undefined,
    toolCalls,
    createdAt: r.created_at,
  };
}

export async function listChatSessions(limit = 60): Promise<AIChatSession[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<ChatSessionRow>(
    `SELECT * FROM ai_chat_sessions ORDER BY updated_at DESC LIMIT ?`,
    limit
  );
  return rows.map(mapChatSessionRow);
}

export async function createChatSession(
  initialTitle = '新对话'
): Promise<AIChatSession> {
  const db = await getDb();
  const now = new Date().toISOString();
  const session: AIChatSession = {
    id: generateId('chat'),
    title: initialTitle.trim() || '新对话',
    previewText: '',
    messageCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.runAsync(
    `INSERT INTO ai_chat_sessions (id, title, preview_text, message_count, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
    session.id,
    session.title,
    session.previewText,
    session.createdAt,
    session.updatedAt
  );
  return session;
}

export async function renameChatSession(
  sessionId: string,
  newTitle: string
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE ai_chat_sessions SET title = ?, updated_at = ? WHERE id = ?`,
    newTitle.trim() || '对话',
    new Date().toISOString(),
    sessionId
  );
}

export async function deleteChatSession(sessionId: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(`DELETE FROM ai_chat_messages WHERE session_id = ?`, sessionId);
  await db.runAsync(`DELETE FROM ai_chat_sessions WHERE id = ?`, sessionId);
}

export async function listChatMessages(
  sessionId: string
): Promise<ChatMessage[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<ChatMessageRow>(
    `SELECT * FROM ai_chat_messages WHERE session_id = ? ORDER BY created_at ASC`,
    sessionId
  );
  return rows.map(mapChatMessageRow);
}

export async function appendChatMessage(
  sessionId: string,
  input: {
    id?: string;
    role: 'user' | 'assistant';
    content: string;
    modelUsed?: string;
    toolCalls?: ChatToolCallRecord[];
    createdAt?: string;
  }
): Promise<ChatMessage> {
  const db = await getDb();
  const now = input.createdAt || new Date().toISOString();
  const msg: ChatMessage = {
    id: input.id || generateId('cmsg'),
    sessionId,
    role: input.role,
    content: input.content,
    modelUsed: input.modelUsed,
    toolCalls: input.toolCalls,
    createdAt: now,
  };

  await db.runAsync(
    `INSERT OR REPLACE INTO ai_chat_messages (id, session_id, role, content, model_used, tool_calls_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    msg.id,
    sessionId,
    msg.role,
    msg.content,
    msg.modelUsed || null,
    msg.toolCalls && msg.toolCalls.length > 0
      ? JSON.stringify(msg.toolCalls)
      : null,
    msg.createdAt
  );

  // 更新会话摘要、计数与首问自动标题
  const existingSession = await db.getFirstAsync<ChatSessionRow>(
    `SELECT * FROM ai_chat_sessions WHERE id = ?`,
    sessionId
  );
  if (existingSession) {
    const nextCount = (existingSession.message_count || 0) + 1;
    const cleanPreview = msg.content.replace(/\s+/g, ' ').trim().slice(0, 80);
    let nextTitle = existingSession.title;
    if (
      msg.role === 'user' &&
      (existingSession.title === '新对话' || existingSession.message_count === 0)
    ) {
      nextTitle = msg.content.replace(/\s+/g, ' ').trim().slice(0, 22) || '对话';
    }
    await db.runAsync(
      `UPDATE ai_chat_sessions
       SET title = ?, preview_text = ?, message_count = ?, updated_at = ?
       WHERE id = ?`,
      nextTitle,
      cleanPreview,
      nextCount,
      now,
      sessionId
    );
  }

  return msg;
}

export interface ChatHistorySearchHit {
  sessionId: string;
  sessionTitle: string;
  sessionDate: string;
  matchedMessages: {
    role: 'user' | 'assistant';
    contentSnippet: string;
    createdAt: string;
  }[];
}

export async function searchChatHistory(params: {
  query?: string;
  startDate?: string;
  endDate?: string;
  excludeSessionId?: string;
  limit?: number;
}): Promise<ChatHistorySearchHit[]> {
  const db = await getDb();
  const limit = Math.min(20, Math.max(1, params.limit || 8));
  const sessions = await db.getAllAsync<ChatSessionRow>(
    `SELECT * FROM ai_chat_sessions ORDER BY updated_at DESC LIMIT 80`
  );

  const q = (params.query || '').trim().toLowerCase();
  const hits: ChatHistorySearchHit[] = [];

  for (const s of sessions) {
    if (params.excludeSessionId && s.id === params.excludeSessionId) continue;
    const localDate = formatDateKey(new Date(s.created_at));
    const updatedLocalDate = formatDateKey(new Date(s.updated_at));

    if (
      params.startDate &&
      localDate < params.startDate &&
      updatedLocalDate < params.startDate
    ) {
      continue;
    }
    if (params.endDate && localDate > params.endDate) {
      continue;
    }

    const msgRows = await db.getAllAsync<ChatMessageRow>(
      `SELECT * FROM ai_chat_messages WHERE session_id = ? ORDER BY created_at ASC`,
      s.id
    );
    if (msgRows.length === 0) continue;

    const titleMatches = !q || s.title.toLowerCase().includes(q);
    const matchingMsgs = msgRows.filter(
      (m) => titleMatches || m.content.toLowerCase().includes(q)
    );

    if (matchingMsgs.length > 0) {
      hits.push({
        sessionId: s.id,
        sessionTitle: s.title,
        sessionDate: localDate,
        matchedMessages: matchingMsgs.slice(0, 6).map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          contentSnippet: m.content.slice(0, 260),
          createdAt: m.created_at,
        })),
      });
      if (hits.length >= limit) break;
    }
  }

  return hits;
}

// ==================== API Key Backup Cipher & Full JSON Backup ====================

export async function exportFullBackupJson(): Promise<void> {
  const db = await getDb();
  const goals = await loadUserGoals();
  const bodyProfile = await loadBodyProfile();
  const providers = await loadAIProviders();
  const routing = await loadAIRouting();
  const ingredients = await listIngredients();
  const recipes = await listSavedRecipes();
  const weightLogs = await listWeightRecords(500);
  const dayTrainingModes = await loadDayTrainingModesMap();

  // 连同所有服务商的 API Key 加密打包导出，换包导入无需重填 Key
  const encryptedApiKeys: Record<string, string> = {};
  for (const p of providers) {
    const rawKey = await getProviderApiKey(p.id);
    if (rawKey.trim()) {
      encryptedApiKeys[p.id] = encryptApiKeyForBackup(rawKey.trim());
    }
  }

  const allMemoRows = await db.getAllAsync<QuickMemoRow>(
    `SELECT * FROM quick_memos ORDER BY date DESC, created_at ASC`
  );
  const memos = allMemoRows.map(mapMemoRow);

  const chatSessionRows = await db.getAllAsync<ChatSessionRow>(
    `SELECT * FROM ai_chat_sessions ORDER BY updated_at DESC`
  );
  const chatSessions = chatSessionRows.map(mapChatSessionRow);
  const chatMessageRows = await db.getAllAsync<ChatMessageRow>(
    `SELECT * FROM ai_chat_messages ORDER BY created_at ASC`
  );
  const chatMessages = chatMessageRows.map(mapChatMessageRow);

  const allGroupsRows = await db.getAllAsync<DishGroupRow>(
    `SELECT * FROM dish_groups ORDER BY date DESC, created_at ASC`
  );
  const allItemsRows = await db.getAllAsync<MealItemRow>(
    `SELECT * FROM meal_items`
  );
  const itemsByGroup = new Map<string, MealItemRecord[]>();
  for (const ir of allItemsRows) {
    const list = itemsByGroup.get(ir.group_id) || [];
    list.push(mapMealItemRow(ir));
    itemsByGroup.set(ir.group_id, list);
  }
  const dishGroups: DishGroup[] = allGroupsRows.map((gr) => ({
    id: gr.id,
    date: gr.date,
    mealType: gr.meal_type as MealType,
    name: gr.name,
    isSingleItem: Boolean(gr.is_single_item),
    note: gr.note,
    createdAt: gr.created_at,
    items: itemsByGroup.get(gr.id) || [],
  }));

  const payload: FullBackupPayload = {
    version: 6,
    exportedAt: new Date().toISOString(),
    goals,
    bodyProfile,
    providers,
    routing,
    encryptedApiKeys,
    ingredients,
    recipes,
    dishGroups,
    memos,
    weightLogs,
    dayTrainingModes,
    chatSessions,
    chatMessages,
  };

  const dateTag = new Date().toISOString().slice(0, 10);
  const fileName = `pantry-diet-backup-${dateTag}.json`;
  const jsonText = JSON.stringify(payload, null, 2);

  const outFile = new File(Paths.cache, fileName);
  await outFile.write(jsonText);

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(outFile.uri, {
      mimeType: 'application/json',
      dialogTitle: '导出私厨食记全量备份（含加密 API Key）',
      UTI: 'public.json',
    });
  } else {
    throw new Error('当前环境不支持系统分享面板，请在真机上导出');
  }
}

export async function readAndValidateBackupFromUri(
  rawUri: string
): Promise<FullBackupPayload> {
  // 处理 iOS 外部打开传入的中文或特殊字符编码 file:// 路径
  let normalizedUri = rawUri;
  if (rawUri.startsWith('file://')) {
    try {
      normalizedUri = decodeURI(rawUri);
    } catch {
      normalizedUri = rawUri;
    }
  }
  let content = '';
  try {
    const file = new File(normalizedUri);
    content = await file.text();
  } catch {
    const fallbackFile = new File(rawUri);
    content = await fallbackFile.text();
  }

  const parsed = JSON.parse(content) as FullBackupPayload;
  if (
    !parsed ||
    !Array.isArray(parsed.ingredients) ||
    !Array.isArray(parsed.dishGroups)
  ) {
    throw new Error('该 JSON 文件不是私厨食记的有效备份格式');
  }
  return parsed;
}

export interface BackupRestoreResult {
  ingredientsCount: number;
  daysCount: number;
  keysRestoredCount: number;
  memosCount: number;
}

export async function applyBackupPayload(
  parsed: FullBackupPayload
): Promise<BackupRestoreResult> {
  const db = await getDb();
  if (parsed.goals) await saveUserGoals(parsed.goals);
  if (parsed.bodyProfile) {
    await saveBodyProfile({ ...DEFAULT_BODY_PROFILE, ...parsed.bodyProfile });
  }
  if (Array.isArray(parsed.providers) && parsed.providers.length > 0) {
    await saveAIProviders(parsed.providers);
  }
  if (parsed.routing) {
    await saveAIRouting({ ...DEFAULT_AI_ROUTING, ...parsed.routing });
  }

  let keysRestoredCount = 0;
  if (parsed.encryptedApiKeys && typeof parsed.encryptedApiKeys === 'object') {
    for (const [provId, encVal] of Object.entries(parsed.encryptedApiKeys)) {
      if (typeof encVal === 'string' && encVal.trim()) {
        const plain = decryptApiKeyFromBackup(encVal.trim());
        if (plain) {
          await saveProviderApiKey(provId, plain);
          keysRestoredCount++;
        }
      }
    }
  }

  for (const ing of parsed.ingredients) {
    await upsertIngredientInternal(db, { ...ing, deletedAt: null });
  }
  if (Array.isArray(parsed.recipes)) {
    for (const rec of parsed.recipes) {
      await upsertRecipeInternal(db, { ...rec, deletedAt: null });
    }
  }

  for (const grp of parsed.dishGroups) {
    await db.runAsync(
      `INSERT OR REPLACE INTO dish_groups (id, date, meal_type, name, is_single_item, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      grp.id,
      grp.date,
      grp.mealType,
      grp.name,
      grp.isSingleItem ? 1 : 0,
      grp.note || '',
      grp.createdAt
    );
    await db.runAsync(`DELETE FROM meal_items WHERE group_id = ?`, grp.id);
    for (const it of grp.items) {
      await db.runAsync(
        `INSERT OR REPLACE INTO meal_items (
          id, group_id, ingredient_id, ingredient_name, grams, unit_label,
          calories, protein, fat, carbs, sodium,
          calories_per_100, protein_per_100, fat_per_100, carbs_per_100, sodium_per_100
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        it.id,
        grp.id,
        it.ingredientId,
        it.ingredientName,
        it.grams,
        it.unitLabel,
        it.calories,
        it.protein,
        it.fat,
        it.carbs,
        it.sodium,
        it.caloriesPer100,
        it.proteinPer100,
        it.fatPer100,
        it.carbsPer100,
        it.sodiumPer100
      );
    }
  }

  let memosCount = 0;
  if (Array.isArray(parsed.memos)) {
    for (const m of parsed.memos) {
      await db.runAsync(
        `INSERT OR REPLACE INTO quick_memos (id, date, time_label, content, is_converted, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        m.id,
        m.date,
        m.timeLabel,
        m.content,
        m.isConverted ? 1 : 0,
        m.createdAt,
        m.updatedAt
      );
      memosCount++;
    }
  }

  if (Array.isArray(parsed.weightLogs)) {
    for (const w of parsed.weightLogs) {
      await saveWeightRecord(w);
    }
  }

  if (
    parsed.dayTrainingModes &&
    typeof parsed.dayTrainingModes === 'object'
  ) {
    for (const [dt, md] of Object.entries(parsed.dayTrainingModes)) {
      if (md === 'workout' || md === 'rest') {
        await setDayTrainingMode(dt, md);
      }
    }
  }

  if (Array.isArray(parsed.chatSessions)) {
    for (const cs of parsed.chatSessions) {
      await db.runAsync(
        `INSERT OR REPLACE INTO ai_chat_sessions (id, title, preview_text, message_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        cs.id,
        cs.title,
        cs.previewText || '',
        cs.messageCount || 0,
        cs.createdAt,
        cs.updatedAt
      );
    }
  }
  if (Array.isArray(parsed.chatMessages)) {
    for (const cm of parsed.chatMessages) {
      if (!cm.sessionId) continue;
      await db.runAsync(
        `INSERT OR REPLACE INTO ai_chat_messages (id, session_id, role, content, model_used, tool_calls_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        cm.id,
        cm.sessionId,
        cm.role,
        cm.content,
        cm.modelUsed || null,
        cm.toolCalls && cm.toolCalls.length > 0
          ? JSON.stringify(cm.toolCalls)
          : null,
        cm.createdAt
      );
    }
  }

  const uniqueDays = new Set(parsed.dishGroups.map((g) => g.date));
  return {
    ingredientsCount: parsed.ingredients.length,
    daysCount: uniqueDays.size,
    keysRestoredCount,
    memosCount,
  };
}

export async function importFullBackupJson(): Promise<BackupRestoreResult | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', '*/*'],
    copyToCacheDirectory: true,
  });

  if (picked.canceled || !picked.assets || picked.assets.length === 0) {
    return null;
  }

  const asset = picked.assets[0];
  const parsed = await readAndValidateBackupFromUri(asset.uri);
  return applyBackupPayload(parsed);
}
