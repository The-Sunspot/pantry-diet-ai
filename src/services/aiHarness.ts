import {
  AddDishGroupInput,
  addDishGroupsBatch,
  addQuickMemo,
  applyDayMealMutations,
  deleteIngredient,
  deleteQuickMemo,
  deleteSavedRecipe,
  deleteWeightRecord,
  getDishGroupsInDateRange,
  getProviderApiKey,
  getRecentDailyMacroTotals,
  listChatMessages,
  listIngredients,
  listQuickMemosInDateRange,
  listSavedRecipes,
  listTrashedItems,
  listWeightRecords,
  loadBodyProfile,
  loadCachedRemoteCatalog,
  loadDayTrainingModesMap,
  loadUserGoals,
  markQuickMemosConverted,
  recordApiUsageLog,
  restoreTrashedEntry,
  saveBodyProfile,
  saveIngredient,
  saveRecipeTemplate,
  saveUserGoals,
  saveWeightRecord,
  searchChatHistory,
  setDayTrainingMode,
  updateQuickMemoContent,
} from '../db/database';
import {
  ActivityLevel,
  AIProviderConfig,
  AIRoutingConfig,
  ChatMessage,
  ChatToolCallRecord,
  DayMealMutationOp,
  DayTrainingMode,
  Ingredient,
  IngredientCategory,
  MEAL_LABELS,
  MealType,
  TaskModelBinding,
} from '../types/models';
import {
  analyzeWeightAndDietTrend,
  buildSmoothedWeightSeries,
  computeDynamicDailyGoals,
  estimateBodyComposition,
} from '../utils/bodyMetrics';
import {
  HARNESS_TOOL_LABELS,
  HARNESS_TOOLS,
} from '../utils/harnessSchemas';
import {
  formatDateKey,
  formatFriendlyDate,
  round0,
  round1,
  sumDishGroups,
  sumMealItems,
} from '../utils/nutrition';
import { normalizeBaseUrl } from './aiService';

export type AppTabKey = 'daily' | 'memo' | 'body' | 'kitchen' | 'settings';

export interface HarnessNavigationAction {
  date?: string;
  tab?: AppTabKey;
}

interface HarnessExecContext {
  currentSessionId: string;
  selectedDate: string;
  onMutated: () => void;
  onNavigate: (nav: HarnessNavigationAction) => void;
}

function buildAuthHeaders(
  baseUrl: string,
  apiKey: string
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey.trim()}`,
  };
  if (baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://pantry-diet-ai.local';
    headers['X-Title'] = 'PantryDietAI';
  }
  return headers;
}

async function recordHarnessUsage(
  providerId: string,
  model: string,
  usageObj: any
): Promise<void> {
  if (!usageObj) return;
  const promptTokens = Number(usageObj.prompt_tokens) || 0;
  const completionTokens = Number(usageObj.completion_tokens) || 0;
  const totalTokens =
    Number(usageObj.total_tokens) || promptTokens + completionTokens;

  let costUsd = 0;
  if (typeof usageObj.cost === 'number' && Number.isFinite(usageObj.cost)) {
    costUsd = usageObj.cost;
  } else {
    const catalog = await loadCachedRemoteCatalog(providerId);
    const meta = catalog.find((m) => m.id === model);
    if (meta && (meta.promptPricePerM || meta.completionPricePerM)) {
      costUsd =
        (promptTokens / 1_000_000) * (meta.promptPricePerM || 0) +
        (completionTokens / 1_000_000) * (meta.completionPricePerM || 0);
    } else {
      costUsd =
        (promptTokens / 1_000_000) * 0.2 +
        (completionTokens / 1_000_000) * 0.6;
    }
  }

  await recordApiUsageLog({
    providerId,
    model,
    taskType: 'unified_agent_harness',
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
  });
}

function matchIngredientInPantry(
  pantry: Ingredient[],
  idOrNull?: string | null,
  nameQuery?: string
): Ingredient | null {
  if (idOrNull) {
    const byId = pantry.find((p) => p.id === idOrNull);
    if (byId) return byId;
  }
  const q = (nameQuery || '').trim().toLowerCase();
  if (!q) return null;
  const exact = pantry.find(
    (p) =>
      p.name.toLowerCase() === q ||
      p.name.split('（')[0].trim().toLowerCase() === q
  );
  if (exact) return exact;
  return (
    pantry.find(
      (p) =>
        p.name.toLowerCase().includes(q) || q.includes(p.name.split('（')[0].trim().toLowerCase())
    ) || null
  );
}

/**
 * 执行单个 Harness 工具调用，返回传给大模型的 JSON 数据以及展示给用户的简短操作回执
 */
async function executeHarnessTool(
  toolName: string,
  rawArgs: any,
  ctx: HarnessExecContext
): Promise<{ result: any; summary: string; ok: boolean }> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  try {
    switch (toolName) {
      // ==================== 1. 历史会话记忆 ====================
      case 'search_chat_history': {
        const hits = await searchChatHistory({
          query: args.query ? String(args.query) : undefined,
          startDate: args.startDate ? String(args.startDate) : undefined,
          endDate: args.endDate ? String(args.endDate) : undefined,
          excludeSessionId: ctx.currentSessionId,
          limit: Number(args.limit) || 8,
        });
        return {
          ok: true,
          summary: `检索历史对话（找到 ${hits.length} 个相关会话）`,
          result: { count: hits.length, sessions: hits },
        };
      }

      case 'read_chat_session': {
        const sid = String(args.sessionId || '');
        const msgs = await listChatMessages(sid);
        return {
          ok: true,
          summary: `读取历史会话详情（${msgs.length} 条消息）`,
          result: {
            sessionId: sid,
            messages: msgs.map((m) => ({
              role: m.role,
              content: m.content,
              createdAt: m.createdAt,
            })),
          },
        };
      }

      // ==================== 2. 饮食记录查询 / 新增 / 修改 ====================
      case 'get_meals_by_date_range': {
        const startDate = String(args.startDate || ctx.selectedDate);
        const endDate = String(args.endDate || startDate);
        const groups = await getDishGroupsInDateRange(startDate, endDate);

        const byDate = new Map<string, typeof groups>();
        for (const g of groups) {
          const arr = byDate.get(g.date) || [];
          arr.push(g);
          byDate.set(g.date, arr);
        }

        const days = Array.from(byDate.entries()).map(([date, dGroups]) => {
          const dayTotal = sumDishGroups(dGroups);
          return {
            date,
            total: dayTotal,
            dishes: dGroups.map((g) => ({
              groupId: g.id,
              mealType: g.mealType,
              mealLabel: MEAL_LABELS[g.mealType],
              name: g.name,
              isSingleItem: g.isSingleItem,
              note: g.note,
              dishTotal: sumMealItems(g.items),
              items: g.items.map((it) => ({
                itemId: it.id,
                ingredientId: it.ingredientId,
                ingredientName: it.ingredientName,
                grams: it.grams,
                unit: it.unitLabel,
                calories: it.calories,
                protein: it.protein,
                fat: it.fat,
                carbs: it.carbs,
                sodium: it.sodium,
              })),
            })),
          };
        });

        const rangeLabel =
          startDate === endDate ? startDate : `${startDate} ~ ${endDate}`;
        return {
          ok: true,
          summary: `读取饮食记录 (${rangeLabel}，共 ${groups.length} 道餐食)`,
          result: {
            startDate,
            endDate,
            loggedDaysCount: days.length,
            totalDishesCount: groups.length,
            days,
          },
        };
      }

      case 'add_meal_dishes': {
        const date = String(args.date || ctx.selectedDate);
        const rawDishes: any[] = Array.isArray(args.dishes) ? args.dishes : [];
        if (rawDishes.length === 0) {
          throw new Error('dishes 列表不能为空');
        }
        const pantry = await listIngredients();
        const validMeals: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
        const batch: AddDishGroupInput[] = [];

        for (const d of rawDishes) {
          const mt: MealType = validMeals.includes(d.mealType)
            ? d.mealType
            : 'lunch';
          const rawItems: any[] = Array.isArray(d.items) ? d.items : [];
          const items: AddDishGroupInput['items'] = [];

          for (const it of rawItems) {
            const grams = Math.max(0.5, round1(Number(it.grams) || 100));
            const matched = matchIngredientInPantry(
              pantry,
              it.ingredientId,
              it.ingredientName
            );
            items.push({
              ingredientId: matched ? matched.id : null,
              ingredientName: matched
                ? matched.name
                : String(it.ingredientName || d.name || '食物').trim(),
              grams,
              unitLabel:
                (matched ? matched.unitLabel : it.unitLabel) === 'ml'
                  ? 'ml'
                  : 'g',
              caloriesPer100: matched
                ? matched.caloriesPer100
                : Math.max(0, round1(Number(it.caloriesPer100) || 100)),
              proteinPer100: matched
                ? matched.proteinPer100
                : Math.max(0, round1(Number(it.proteinPer100) || 0)),
              fatPer100: matched
                ? matched.fatPer100
                : Math.max(0, round1(Number(it.fatPer100) || 0)),
              carbsPer100: matched
                ? matched.carbsPer100
                : Math.max(0, round1(Number(it.carbsPer100) || 0)),
              sodiumPer100: matched
                ? matched.sodiumPer100
                : Math.max(0, round0(Number(it.sodiumPer100) || 0)),
            });
          }

          if (items.length > 0) {
            batch.push({
              date,
              mealType: mt,
              name: String(d.name || items[0].ingredientName).trim(),
              isSingleItem:
                items.length === 1 ? Boolean(d.isSingleItem ?? true) : false,
              note: String(d.note || '').trim(),
              items,
            });
          }
        }

        await addDishGroupsBatch(batch);
        ctx.onMutated();
        const names = batch
          .map((b) => `${MEAL_LABELS[b.mealType]}「${b.name}」`)
          .join('、');
        return {
          ok: true,
          summary: `已记入 ${date}：${names}`,
          result: { addedCount: batch.length, date, added: names },
        };
      }

      case 'modify_meal_records': {
        const date = String(args.date || ctx.selectedDate);
        const rawMuts: any[] = Array.isArray(args.mutations)
          ? args.mutations
          : [];
        const pantry = await listIngredients();
        const validMeals: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
        const ops: DayMealMutationOp[] = [];

        for (const m of rawMuts) {
          if (!m || typeof m.op !== 'string') continue;
          if (m.op === 'update_item_grams' && m.itemId) {
            const g = Math.max(0, round1(Number(m.newGrams) || 0));
            ops.push({
              op: 'update_item_grams',
              itemId: String(m.itemId),
              newGrams: g,
              description: String(m.description || `修改配料克数为 ${g}g`),
            });
          } else if (m.op === 'delete_item' && m.itemId) {
            ops.push({
              op: 'delete_item',
              itemId: String(m.itemId),
              description: String(m.description || '删除单项配料'),
            });
          } else if (m.op === 'delete_group' && m.groupId) {
            ops.push({
              op: 'delete_group',
              groupId: String(m.groupId),
              description: String(m.description || '删除整道餐食'),
            });
          } else if (m.op === 'rename_group' && m.groupId) {
            ops.push({
              op: 'rename_group',
              groupId: String(m.groupId),
              newName: String(m.newName || '餐食').trim(),
              newMealType: validMeals.includes(m.newMealType)
                ? m.newMealType
                : undefined,
              description: String(
                m.description || `更新餐食名称/餐次为 ${m.newName || ''}`
              ),
            });
          } else if (m.op === 'add_item_to_group' && m.groupId) {
            const matched = matchIngredientInPantry(
              pantry,
              m.ingredientId,
              m.ingredientName
            );
            const grams = Math.max(
              0.5,
              round1(Number(m.grams) || matched?.defaultGrams || 15)
            );
            const ingName = matched
              ? matched.name
              : String(m.ingredientName || '配料').trim();
            ops.push({
              op: 'add_item_to_group',
              groupId: String(m.groupId),
              ingredientId: matched ? matched.id : null,
              ingredientName: ingName,
              grams,
              unitLabel:
                (matched ? matched.unitLabel : m.unitLabel) === 'ml'
                  ? 'ml'
                  : 'g',
              caloriesPer100: matched
                ? matched.caloriesPer100
                : Math.max(0, round1(Number(m.caloriesPer100) || 0)),
              proteinPer100: matched
                ? matched.proteinPer100
                : Math.max(0, round1(Number(m.proteinPer100) || 0)),
              fatPer100: matched
                ? matched.fatPer100
                : Math.max(0, round1(Number(m.fatPer100) || 0)),
              carbsPer100: matched
                ? matched.carbsPer100
                : Math.max(0, round1(Number(m.carbsPer100) || 0)),
              sodiumPer100: matched
                ? matched.sodiumPer100
                : Math.max(0, round0(Number(m.sodiumPer100) || 0)),
              description: String(
                m.description || `补加 ${ingName} ${grams}g`
              ),
            });
          }
        }

        if (ops.length === 0) {
          throw new Error('未提供有效的修改指令或缺少真实的 groupId/itemId');
        }
        await applyDayMealMutations(date, ops);
        ctx.onMutated();
        return {
          ok: true,
          summary: `已更新 ${date} 饮食记录（${ops.map((o) => o.description).join('；')}）`,
          result: { appliedCount: ops.length, descriptions: ops.map((o) => o.description) },
        };
      }

      // ==================== 3. 随手备忘录 ====================
      case 'list_memos': {
        const startDate = String(args.startDate || ctx.selectedDate);
        const endDate = String(args.endDate || startDate);
        const memos = await listQuickMemosInDateRange(
          startDate,
          endDate,
          Boolean(args.onlyUnconverted)
        );
        return {
          ok: true,
          summary: `查询随手备忘（共 ${memos.length} 条）`,
          result: { count: memos.length, memos },
        };
      }

      case 'add_memo': {
        const date = String(args.date || ctx.selectedDate);
        const content = String(args.content || '').trim();
        if (!content) throw new Error('备忘内容不能为空');
        const created = await addQuickMemo(date, content);
        ctx.onMutated();
        return {
          ok: true,
          summary: `已新增备忘 (${date})：「${content.slice(0, 18)}」`,
          result: { memo: created },
        };
      }

      case 'update_memo': {
        const memoId = String(args.memoId || '');
        if (!memoId) throw new Error('缺少 memoId');
        if (typeof args.content === 'string' && args.content.trim()) {
          await updateQuickMemoContent(memoId, args.content.trim());
        }
        if (typeof args.isConverted === 'boolean') {
          await markQuickMemosConverted([memoId], args.isConverted);
        }
        ctx.onMutated();
        return {
          ok: true,
          summary: `已修改随手备忘 (${memoId.slice(0, 8)})`,
          result: { updated: true, memoId },
        };
      }

      case 'delete_memo': {
        const memoId = String(args.memoId || '');
        if (!memoId) throw new Error('缺少 memoId');
        await deleteQuickMemo(memoId);
        ctx.onMutated();
        return {
          ok: true,
          summary: '已删除指定随手备忘',
          result: { deleted: true, memoId },
        };
      }

      // ==================== 4. 厨房食材、常用菜谱与回收站 ====================
      case 'list_pantry_ingredients': {
        const all = await listIngredients();
        const q = String(args.query || '').trim().toLowerCase();
        const cat = String(args.category || 'all');
        const filtered = all.filter((i) => {
          if (cat && cat !== 'all' && i.category !== cat) return false;
          if (
            q &&
            !i.name.toLowerCase().includes(q) &&
            !i.brandOrNote.toLowerCase().includes(q)
          ) {
            return false;
          }
          return true;
        });
        return {
          ok: true,
          summary: `查询厨房食材库（匹配 ${filtered.length} 项）`,
          result: {
            count: filtered.length,
            ingredients: filtered.map((i) => ({
              id: i.id,
              name: i.name,
              brandOrNote: i.brandOrNote,
              category: i.category,
              unit: i.unitLabel,
              defaultGrams: i.defaultGrams,
              isPinned: i.isPinned,
              per100: {
                kcal: i.caloriesPer100,
                protein: i.proteinPer100,
                fat: i.fatPer100,
                carbs: i.carbsPer100,
                sodium: i.sodiumPer100,
              },
            })),
          },
        };
      }

      case 'upsert_pantry_ingredient': {
        const all = await listIngredients();
        const existing = args.id ? all.find((x) => x.id === args.id) : null;
        const validCats: IngredientCategory[] = [
          'staple',
          'protein',
          'veg_fruit',
          'seasoning',
          'snack_drink',
          'other',
        ];
        const cat: IngredientCategory = validCats.includes(args.category)
          ? args.category
          : existing?.category || 'other';

        const saved = await saveIngredient({
          id: existing?.id,
          createdAt: existing?.createdAt,
          name: String(args.name || existing?.name || '新食材').trim(),
          brandOrNote: String(
            args.brandOrNote ?? existing?.brandOrNote ?? 'AI 助手录入'
          ).trim(),
          category: cat,
          unitLabel:
            (args.unitLabel ?? existing?.unitLabel) === 'ml' ? 'ml' : 'g',
          defaultGrams: Math.max(
            1,
            Number(args.defaultGrams ?? existing?.defaultGrams ?? 100)
          ),
          caloriesPer100: Math.max(
            0,
            round1(Number(args.caloriesPer100 ?? existing?.caloriesPer100 ?? 0))
          ),
          proteinPer100: Math.max(
            0,
            round1(Number(args.proteinPer100 ?? existing?.proteinPer100 ?? 0))
          ),
          fatPer100: Math.max(
            0,
            round1(Number(args.fatPer100 ?? existing?.fatPer100 ?? 0))
          ),
          carbsPer100: Math.max(
            0,
            round1(Number(args.carbsPer100 ?? existing?.carbsPer100 ?? 0))
          ),
          sodiumPer100: Math.max(
            0,
            round0(Number(args.sodiumPer100 ?? existing?.sodiumPer100 ?? 0))
          ),
          sourceType: existing?.sourceType || 'manual',
          isPinned:
            typeof args.isPinned === 'boolean'
              ? args.isPinned
              : (existing?.isPinned ?? true),
          usageCount: existing?.usageCount ?? 0,
        });
        ctx.onMutated();
        return {
          ok: true,
          summary: `${existing ? '已更新' : '已新增'}厨房食材「${saved.name}」`,
          result: { ingredient: saved },
        };
      }

      case 'delete_pantry_ingredient': {
        const id = String(args.ingredientId || '');
        if (!id) throw new Error('缺少 ingredientId');
        await deleteIngredient(id);
        ctx.onMutated();
        return {
          ok: true,
          summary: '已将食材移入厨房回收站（保留3天）',
          result: { deletedToTrash: true, ingredientId: id },
        };
      }

      case 'list_saved_recipes': {
        const recipes = await listSavedRecipes();
        return {
          ok: true,
          summary: `查询常用菜谱（共 ${recipes.length} 个）`,
          result: { count: recipes.length, recipes },
        };
      }

      case 'upsert_saved_recipe': {
        const pantry = await listIngredients();
        const rawItems: any[] = Array.isArray(args.items) ? args.items : [];
        const items = rawItems.map((it) => {
          const matched = matchIngredientInPantry(
            pantry,
            it.ingredientId,
            it.ingredientName
          );
          return {
            ingredientId: matched ? matched.id : null,
            ingredientName: matched
              ? matched.name
              : String(it.ingredientName || '配料').trim(),
            grams: Math.max(0.5, round1(Number(it.grams) || 50)),
            unitLabel:
              (matched ? matched.unitLabel : it.unitLabel) === 'ml'
                ? ('ml' as const)
                : ('g' as const),
            caloriesPer100: matched
              ? matched.caloriesPer100
              : Math.max(0, round1(Number(it.caloriesPer100) || 0)),
            proteinPer100: matched
              ? matched.proteinPer100
              : Math.max(0, round1(Number(it.proteinPer100) || 0)),
            fatPer100: matched
              ? matched.fatPer100
              : Math.max(0, round1(Number(it.fatPer100) || 0)),
            carbsPer100: matched
              ? matched.carbsPer100
              : Math.max(0, round1(Number(it.carbsPer100) || 0)),
            sodiumPer100: matched
              ? matched.sodiumPer100
              : Math.max(0, round0(Number(it.sodiumPer100) || 0)),
          };
        });
        const saved = await saveRecipeTemplate({
          id: args.id ? String(args.id) : undefined,
          name: String(args.name || '自制菜谱').trim(),
          note: String(args.note || '').trim(),
          items,
        });
        ctx.onMutated();
        return {
          ok: true,
          summary: `已保存常用菜谱「${saved.name}」`,
          result: { recipe: saved },
        };
      }

      case 'delete_saved_recipe': {
        const id = String(args.recipeId || '');
        if (!id) throw new Error('缺少 recipeId');
        await deleteSavedRecipe(id);
        ctx.onMutated();
        return {
          ok: true,
          summary: '已将菜谱移入回收站',
          result: { deletedToTrash: true, recipeId: id },
        };
      }

      case 'manage_recycle_bin': {
        if (args.action === 'restore') {
          const kind = args.kind === 'recipe' ? 'recipe' : 'ingredient';
          const id = String(args.id || '');
          if (!id) throw new Error('恢复项目缺少 id');
          await restoreTrashedEntry(kind, id);
          ctx.onMutated();
          return {
            ok: true,
            summary: `已从回收站恢复${kind === 'recipe' ? '菜谱' : '食材'}`,
            result: { restored: true, kind, id },
          };
        }
        const trashed = await listTrashedItems();
        return {
          ok: true,
          summary: `查看回收站（共 ${trashed.length} 项）`,
          result: {
            count: trashed.length,
            items: trashed.map((t) => ({
              kind: t.kind,
              id: t.item.id,
              name: t.item.name,
              deletedAt: t.deletedAt,
            })),
          },
        };
      }

      // ==================== 5. 身体趋势、体重体脂与动态目标 ====================
      case 'get_body_and_goal_status': {
        const targetDate = String(args.date || ctx.selectedDate);
        const limit = Math.min(60, Math.max(3, Number(args.limitRecords) || 14));
        const [profile, manualGoals, weights, tModes, dietHist] =
          await Promise.all([
            loadBodyProfile(),
            loadUserGoals(),
            listWeightRecords(limit),
            loadDayTrainingModesMap(),
            getRecentDailyMacroTotals(30),
          ]);
        const mode: DayTrainingMode = tModes[targetDate] || 'rest';
        const dyn = computeDynamicDailyGoals({
          profile,
          latestWeight: weights[0] || null,
          trainingMode: mode,
          currentSodiumGoal: manualGoals.dailySodium,
        });
        const smoothed = buildSmoothedWeightSeries(weights, 30);
        const diag = analyzeWeightAndDietTrend({
          smoothedSeries: smoothed,
          dietHistory: dietHist,
          currentRestTdeeKcal: dyn.restTdeeKcal,
          dailySodiumGoal: manualGoals.dailySodium,
        });

        return {
          ok: true,
          summary: `读取身体趋势与动态目标（体重记录 ${weights.length} 条）`,
          result: {
            date: targetDate,
            trainingMode: mode,
            bodyProfile: profile,
            activeGoals: profile.autoSyncGoals ? dyn.goals : manualGoals,
            dynamicCalculation: dyn,
            diagnostics: diag,
            recentWeights: weights.map((w) => ({
              recordId: w.id,
              date: w.date,
              weightKg: w.weightKg,
              bodyFatPct: w.bodyFatPct,
              fatFreeMassKg: w.fatFreeMassKg,
              bmi: w.bmi,
              source: w.source,
              note: w.note,
            })),
          },
        };
      }

      case 'log_or_delete_body_weight': {
        if (args.action === 'delete') {
          const rid = String(args.recordId || '');
          if (!rid) throw new Error('删除称重记录缺少 recordId');
          await deleteWeightRecord(rid);
          ctx.onMutated();
          return {
            ok: true,
            summary: '已删除指定体重记录',
            result: { deleted: true, recordId: rid },
          };
        }
        const date = String(args.date || ctx.selectedDate);
        const wKg = Number(args.weightKg);
        if (!Number.isFinite(wKg) || wKg < 25 || wKg > 230) {
          throw new Error('weightKg 必须在 25 ~ 230 kg 之间（若是斤请先除以2）');
        }
        const profile = await loadBodyProfile();
        const bf =
          args.bodyFatPct !== undefined && args.bodyFatPct !== null
            ? Number(args.bodyFatPct)
            : null;
        const est = estimateBodyComposition({
          weightKg: wKg,
          profile,
          explicitBodyFatPct:
            bf !== null && Number.isFinite(bf) && bf > 3 && bf < 65 ? bf : null,
        });
        const saved = await saveWeightRecord({
          date,
          weightKg: est.weightKg,
          bodyFatPct: est.bodyFatPct,
          bmi: est.bmi,
          fatFreeMassKg: est.fatFreeMassKg,
          skeletalMuscleKg: est.skeletalMuscleKg,
          waterPct: est.waterPct,
          impedanceOhm: null,
          bmrKcal: est.bmrKcal,
          source: 'ai_vision_voice',
          note: String(args.note || 'AI 助手记录').trim(),
        });
        ctx.onMutated();
        return {
          ok: true,
          summary: `已记录 ${date} 体重 ${saved.weightKg}kg${saved.bodyFatPct ? `（体脂 ${saved.bodyFatPct}%）` : ''}`,
          result: { record: saved },
        };
      }

      case 'update_body_profile_or_goals': {
        const [curProfile, curGoals] = await Promise.all([
          loadBodyProfile(),
          loadUserGoals(),
        ]);
        const validAct: ActivityLevel[] = [
          'sedentary',
          'light',
          'moderate',
          'active',
        ];
        const nextProfile = { ...curProfile };
        const changedParts: string[] = [];

        if (args.sex === 'male' || args.sex === 'female') {
          nextProfile.sex = args.sex;
          changedParts.push(`性别=${args.sex}`);
        }
        if (Number.isFinite(Number(args.age)) && Number(args.age) >= 12) {
          nextProfile.age = Math.round(Number(args.age));
          changedParts.push(`年龄=${nextProfile.age}`);
        }
        if (
          Number.isFinite(Number(args.heightCm)) &&
          Number(args.heightCm) >= 120
        ) {
          nextProfile.heightCm = Math.round(Number(args.heightCm));
          changedParts.push(`身高=${nextProfile.heightCm}cm`);
        }
        if (
          Number.isFinite(Number(args.initialWeightKg)) &&
          Number(args.initialWeightKg) >= 25
        ) {
          nextProfile.initialWeightKg = Number(args.initialWeightKg);
          changedParts.push(`初始体重=${nextProfile.initialWeightKg}kg`);
        }
        if (
          Number.isFinite(Number(args.targetWeightKg)) &&
          Number(args.targetWeightKg) >= 25
        ) {
          nextProfile.targetWeightKg = Number(args.targetWeightKg);
          changedParts.push(`目标体重=${nextProfile.targetWeightKg}kg`);
        }
        if (validAct.includes(args.activityLevel)) {
          nextProfile.activityLevel = args.activityLevel;
          changedParts.push(`活动档位=${args.activityLevel}`);
        }
        if (
          args.weeklyLossRateKg !== undefined &&
          Number.isFinite(Number(args.weeklyLossRateKg))
        ) {
          nextProfile.weeklyLossRateKg = Math.max(
            0,
            Math.min(1.2, Number(args.weeklyLossRateKg))
          );
          changedParts.push(`每周减重=${nextProfile.weeklyLossRateKg}kg`);
        }
        if (
          args.proteinPerKg !== undefined &&
          Number.isFinite(Number(args.proteinPerKg))
        ) {
          nextProfile.proteinPerKg = Math.max(
            0.8,
            Math.min(3.2, Number(args.proteinPerKg))
          );
          changedParts.push(`蛋白系数=${nextProfile.proteinPerKg}g/kg`);
        }
        if (
          args.fatPerKg !== undefined &&
          Number.isFinite(Number(args.fatPerKg))
        ) {
          nextProfile.fatPerKg = Math.max(
            0.5,
            Math.min(1.8, Number(args.fatPerKg))
          );
          changedParts.push(`脂肪系数=${nextProfile.fatPerKg}g/kg`);
        }
        if (
          args.workoutExtraKcal !== undefined &&
          Number.isFinite(Number(args.workoutExtraKcal))
        ) {
          nextProfile.workoutExtraKcal = Math.max(
            0,
            Math.round(Number(args.workoutExtraKcal))
          );
          changedParts.push(`运动补贴=+${nextProfile.workoutExtraKcal}kcal`);
        }
        if (typeof args.autoSyncGoals === 'boolean') {
          nextProfile.autoSyncGoals = args.autoSyncGoals;
          changedParts.push(
            args.autoSyncGoals ? '开启科学动态目标' : '切为手动固定目标'
          );
        }

        await saveBodyProfile(nextProfile);

        if (
          args.dailySodiumGoalMg !== undefined &&
          Number.isFinite(Number(args.dailySodiumGoalMg))
        ) {
          const nextSodium = Math.max(500, Math.round(Number(args.dailySodiumGoalMg)));
          await saveUserGoals({ ...curGoals, dailySodium: nextSodium });
          changedParts.push(`控钠=${nextSodium}mg`);
        }

        if (args.trainingMode === 'rest' || args.trainingMode === 'workout') {
          const dt = String(args.trainingModeDate || ctx.selectedDate);
          await setDayTrainingMode(dt, args.trainingMode);
          changedParts.push(
            `${dt}设为${args.trainingMode === 'workout' ? '运动日' : '休息日'}`
          );
        }

        ctx.onMutated();
        return {
          ok: true,
          summary: `已更新目标与档案（${changedParts.join('，') || '已保存'}）`,
          result: { updated: changedParts, bodyProfile: nextProfile },
        };
      }

      // ==================== 6. 页面与日期跳转 ====================
      case 'navigate_app_view': {
        const nav: HarnessNavigationAction = {};
        if (
          typeof args.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ) {
          nav.date = args.date;
        }
        const validTabs: AppTabKey[] = [
          'daily',
          'memo',
          'body',
          'kitchen',
          'settings',
        ];
        if (validTabs.includes(args.tab)) {
          nav.tab = args.tab;
        }
        ctx.onNavigate(nav);
        return {
          ok: true,
          summary: `已跳转视图${nav.date ? ` (${nav.date})` : ''}${nav.tab ? ` [${nav.tab}]` : ''}`,
          result: { navigated: nav },
        };
      }

      default:
        return {
          ok: false,
          summary: `未知工具：${toolName}`,
          result: { error: `Unknown tool: ${toolName}` },
        };
    }
  } catch (err: any) {
    return {
      ok: false,
      summary: `${HARNESS_TOOL_LABELS[toolName] || toolName}失败：${err?.message || '异常'}`,
      result: { error: err?.message || 'Tool execution failed' },
    };
  }
}

async function callModelWithToolsOnce(params: {
  providers: AIProviderConfig[];
  binding: TaskModelBinding;
  messages: any[];
  includeTools: boolean;
}): Promise<{ message: any; modelLabel: string }> {
  const { providers, binding, messages, includeTools } = params;
  const provider =
    providers.find((p) => p.id === binding.providerId) || providers[0];
  if (!provider) {
    throw new Error('请先在「AI 与设置」页配置服务商与 API Key');
  }
  const apiKey = await getProviderApiKey(provider.id);
  if (!apiKey) {
    throw new Error(`请先为「${provider.name}」填写 API Key`);
  }
  const model = binding.model.trim() || provider.models[0];
  const baseUrl = normalizeBaseUrl(provider.baseUrl);

  const bodyPayload: Record<string, any> = {
    model,
    messages,
    temperature: 0.35,
  };
  if (includeTools) {
    bodyPayload.tools = HARNESS_TOOLS;
    bodyPayload.tool_choice = 'auto';
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(baseUrl, apiKey),
    },
    body: JSON.stringify(bodyPayload),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `模型 ${model} 请求失败 (${res.status}): ${errText.slice(0, 200)}`
    );
  }

  const data = await res.json();
  await recordHarnessUsage(provider.id, model, data?.usage);
  const message = data?.choices?.[0]?.message;
  if (!message) {
    throw new Error(`模型 ${model} 未返回有效 message`);
  }
  return {
    message,
    modelLabel: `${provider.name} · ${model}`,
  };
}

export async function runUnifiedAgentTurnAsync(params: {
  sessionId: string;
  history: ChatMessage[];
  userMessage: string;
  selectedDate: string;
  activeGoalsSummary: string;
  optionalContextNote?: string;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  overrideBinding?: TaskModelBinding;
  onProgress?: (statusText: string) => void;
}): Promise<{
  reply: string;
  modelUsed: string;
  toolCalls: ChatToolCallRecord[];
  didMutateAppState: boolean;
  navigationAction: HarnessNavigationAction | null;
}> {
  const {
    sessionId,
    history,
    userMessage,
    selectedDate,
    activeGoalsSummary,
    optionalContextNote,
    providers,
    routing,
    overrideBinding,
    onProgress,
  } = params;

  const todayStr = formatDateKey(new Date());
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayStr = formatDateKey(yesterdayDate);

  const systemPrompt = `你是「私厨食记」的全能 AI 营养教练、健身减脂顾问与全权限软件管家。
【当前时间与状态】：
- 今天真实日期：${todayStr}（${formatFriendlyDate(todayStr)}），昨天日期：${yesterdayStr}
- 用户当前在界面选中的日历日期：${selectedDate}（${formatFriendlyDate(selectedDate)}）
- 用户当前生效的每日目标：${activeGoalsSummary}
${optionalContextNote ? `- 本次快捷入口附加上下文：\n${optionalContextNote}\n` : ''}
【你的核心能力（Unified App Tool Harness）】：
1. **自由多轮对话**：用户可以随时向你请教单顿/全天/本周/本月饮食复盘、菜谱做法与油盐优化、健身训练、平台期突破、碳水循环等任何发散话题，请用清晰易读的 Markdown（分段、重点加粗、必要时列简表）自然回答。
2. **跨会话记忆检索**：当用户提到“看一下我们昨天聊的会话”、“上次你建议我的食谱”时，主动调用 \`search_chat_history\` 与 \`read_chat_session\` 查阅以往的历史对话！
3. **全面开放的软件操作能力**：用户可以用自然语言让你操作软件里的**任何功能**：
   - 查/加/改/删任意日期的早午晚加餐（\`get_meals_by_date_range\`、\`add_meal_dishes\`、\`modify_meal_records\`）
   - 查/加/改/删「随手备忘」（\`list_memos\`、\`add_memo\`、\`update_memo\`、\`delete_memo\`）
   - 查/加/改/删「我的厨房」食材调料、常用菜谱及恢复回收站项目（\`list_pantry_ingredients\`、\`upsert_pantry_ingredient\`、\`delete_pantry_ingredient\`、\`list_saved_recipes\`、\`upsert_saved_recipe\`、\`delete_saved_recipe\`、\`manage_recycle_bin\`）
   - 查/记/删体重与体脂数据、修改身体档案与减重速度、切换某天为「休息日/运动日」（\`get_body_and_goal_status\`、\`log_or_delete_body_weight\`、\`update_body_profile_or_goals\`）
   - 切换界面日期或页面（\`navigate_app_view\`）
4. **严谨执行原则**：
   - 在复盘某天/本周/本月饮食，或修改/删除某条已有记录前，若上下文没有真实的记录 ID，请**先调用查询工具读取真实数据和 ID**，严禁瞎编 ID 或猜测用户没说过的饮食！
   - 执行写操作后，在回复中简明清晰地告诉用户你已完成的操作结果。`;

  const conversation: any[] = [{ role: 'system', content: systemPrompt }];
  for (const m of history.slice(-14)) {
    conversation.push({
      role: m.role,
      content: m.content,
    });
  }
  conversation.push({
    role: 'user',
    content: userMessage.trim(),
  });

  const primaryBinding = overrideBinding || routing.deepAnalysis;
  const fallbackBinding = routing.fallback;

  let didMutateAppState = false;
  let navigationAction: HarnessNavigationAction | null = null;
  const toolCallLogs: ChatToolCallRecord[] = [];
  let finalModelLabel = '';

  const execCtx: HarnessExecContext = {
    currentSessionId: sessionId,
    selectedDate,
    onMutated: () => {
      didMutateAppState = true;
    },
    onNavigate: (nav) => {
      navigationAction = { ...(navigationAction || {}), ...nav };
    },
  };

  const MAX_ROUNDS = 6;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let turnRes: { message: any; modelLabel: string };
    try {
      turnRes = await callModelWithToolsOnce({
        providers,
        binding: primaryBinding,
        messages: conversation,
        includeTools: true,
      });
    } catch (primaryErr) {
      const sameAsFallback =
        primaryBinding.providerId === fallbackBinding.providerId &&
        primaryBinding.model === fallbackBinding.model;
      if (!sameAsFallback) {
        try {
          turnRes = await callModelWithToolsOnce({
            providers,
            binding: fallbackBinding,
            messages: conversation,
            includeTools: true,
          });
          turnRes.modelLabel = `${turnRes.modelLabel} (兜底接管)`;
        } catch {
          // 若连带 tools 的兜底也因服务商不兼容 tools 失败，降级为纯对话请求保障不中断
          turnRes = await callModelWithToolsOnce({
            providers,
            binding: primaryBinding,
            messages: conversation,
            includeTools: false,
          });
        }
      } else {
        throw primaryErr;
      }
    }

    finalModelLabel = turnRes.modelLabel;
    const msg = turnRes.message;
    const rawToolCalls: any[] = Array.isArray(msg.tool_calls)
      ? msg.tool_calls
      : [];

    if (rawToolCalls.length === 0) {
      const cleanedReply = String(msg.content || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim();
      return {
        reply:
          cleanedReply ||
          (toolCallLogs.length > 0
            ? `已完成操作：${toolCallLogs.map((t) => t.summary).join('；')}`
            : '模型未返回内容，请重试。'),
        modelUsed: finalModelLabel,
        toolCalls: toolCallLogs,
        didMutateAppState,
        navigationAction,
      };
    }

    // 把 assistant 的 tool_calls 帧压入上下文
    conversation.push({
      role: 'assistant',
      content: msg.content || null,
      tool_calls: rawToolCalls,
    });

    for (const tc of rawToolCalls) {
      const fnName = String(tc?.function?.name || '');
      let parsedArgs: any = {};
      if (typeof tc?.function?.arguments === 'string') {
        try {
          parsedArgs = JSON.parse(tc.function.arguments);
        } catch {
          parsedArgs = {};
        }
      } else if (
        tc?.function?.arguments &&
        typeof tc.function.arguments === 'object'
      ) {
        parsedArgs = tc.function.arguments;
      }

      const friendlyLabel = HARNESS_TOOL_LABELS[fnName] || fnName;
      onProgress?.(`正在执行：${friendlyLabel}...`);

      const execOut = await executeHarnessTool(fnName, parsedArgs, execCtx);
      toolCallLogs.push({
        toolName: fnName,
        summary: execOut.summary,
        ok: execOut.ok,
      });

      conversation.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(execOut.result),
      });
    }
    onProgress?.('正在综合数据生成回复...');
  }

  // 达到最大工具轮次时做最后一次无工具总结收尾
  const finalTurn = await callModelWithToolsOnce({
    providers,
    binding: primaryBinding,
    messages: conversation,
    includeTools: false,
  });
  const finalText = String(finalTurn.message?.content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  return {
    reply: finalText || '已完成多项操作。',
    modelUsed: finalTurn.modelLabel,
    toolCalls: toolCallLogs,
    didMutateAppState,
    navigationAction,
  };
}
