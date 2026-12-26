import {
  DishGroup,
  MEAL_LABELS,
  MEAL_ORDER,
  MacroSummary,
  MealItemRecord,
  MealType,
  UserGoals,
} from '../types/models';

export function generateId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function round1(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 10) / 10;
}

export function round0(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val);
}

/**
 * 中国食品营养成分表通常标注千焦 (kJ)，1 kcal = 4.184 kJ
 */
export function kjToKcal(kj: number): number {
  return round1(kj / 4.184);
}

export function computeMacrosForGrams(
  grams: number,
  per100: {
    caloriesPer100: number;
    proteinPer100: number;
    fatPer100: number;
    carbsPer100: number;
    sodiumPer100: number;
  }
): MacroSummary {
  const ratio = Math.max(0, grams) / 100;
  return {
    calories: round1(per100.caloriesPer100 * ratio),
    protein: round1(per100.proteinPer100 * ratio),
    fat: round1(per100.fatPer100 * ratio),
    carbs: round1(per100.carbsPer100 * ratio),
    sodium: round0(per100.sodiumPer100 * ratio),
  };
}

export function sumMealItems(items: Pick<MealItemRecord, 'calories' | 'protein' | 'fat' | 'carbs' | 'sodium'>[]): MacroSummary {
  let calories = 0;
  let protein = 0;
  let fat = 0;
  let carbs = 0;
  let sodium = 0;
  for (const item of items) {
    calories += item.calories || 0;
    protein += item.protein || 0;
    fat += item.fat || 0;
    carbs += item.carbs || 0;
    sodium += item.sodium || 0;
  }
  return {
    calories: round0(calories),
    protein: round1(protein),
    fat: round1(fat),
    carbs: round1(carbs),
    sodium: round0(sodium),
  };
}

export function sumDishGroups(groups: DishGroup[]): MacroSummary {
  const allItems: MealItemRecord[] = [];
  for (const g of groups) {
    allItems.push(...g.items);
  }
  return sumMealItems(allItems);
}

export function formatDateKey(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDateKey(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function formatFriendlyDate(dateStr: string): string {
  const todayStr = formatDateKey(new Date());
  const d = parseDateKey(dateStr);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const weekday = WEEKDAYS[d.getDay()];
  if (dateStr === todayStr) {
    return `今天 · ${month}月${day}日 ${weekday}`;
  }
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateStr === formatDateKey(yesterday)) {
    return `昨天 · ${month}月${day}日 ${weekday}`;
  }
  return `${month}月${day}日 ${weekday}`;
}

export function getWeekDatesAround(centerDateStr: string): {
  dateStr: string;
  dayNum: number;
  weekdayShort: string;
  isToday: boolean;
}[] {
  const center = parseDateKey(centerDateStr);
  const dayOfWeek = center.getDay(); // 0 (Sun) - 6 (Sat)
  // Start week on Monday
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(center);
  monday.setDate(center.getDate() + mondayOffset);
  const todayStr = formatDateKey(new Date());
  const shortLabels = ['日', '一', '二', '三', '四', '五', '六'];

  const result = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(monday);
    cur.setDate(monday.getDate() + i);
    const ds = formatDateKey(cur);
    result.push({
      dateStr: ds,
      dayNum: cur.getDate(),
      weekdayShort: shortLabels[cur.getDay()],
      isToday: ds === todayStr,
    });
  }
  return result;
}

export function getMonthGrid(year: number, monthZeroIndexed: number): (string | null)[] {
  const firstDay = new Date(year, monthZeroIndexed, 1);
  const lastDay = new Date(year, monthZeroIndexed + 1, 0);
  const startDow = firstDay.getDay();
  const leadingBlanks = startDow === 0 ? 6 : startDow - 1; // Monday-first calendar
  const cells: (string | null)[] = [];
  for (let i = 0; i < leadingBlanks; i++) {
    cells.push(null);
  }
  for (let d = 1; d <= lastDay.getDate(); d++) {
    cells.push(formatDateKey(new Date(year, monthZeroIndexed, d)));
  }
  return cells;
}

export function inferDefaultMealTypeByHour(hour = new Date().getHours()): MealType {
  if (hour >= 5 && hour < 10) return 'breakfast';
  if (hour >= 10 && hour < 15) return 'lunch';
  if (hour >= 16 && hour < 21) return 'dinner';
  return 'snack';
}

export function buildDishMarkdown(group: DishGroup): string {
  const summary = sumMealItems(group.items);
  const lines: string[] = [];
  lines.push(
    `### ${MEAL_LABELS[group.mealType]} - ${group.name}（共 ${summary.calories} kcal | 蛋白质 ${summary.protein}g | 脂肪 ${summary.fat}g | 碳水 ${summary.carbs}g | 钠 ${summary.sodium}mg）`
  );
  for (const item of group.items) {
    lines.push(
      `- ${item.ingredientName}: ${item.grams}${item.unitLabel}（${item.calories} kcal, 蛋白质 ${item.protein}g, 脂肪 ${item.fat}g, 碳水 ${item.carbs}g, 钠 ${item.sodium}mg）`
    );
  }
  if (group.note) {
    lines.push(`- 备注: ${group.note}`);
  }
  return lines.join('\n');
}

export function buildMealMarkdown(
  dateStr: string,
  mealType: MealType,
  groups: DishGroup[]
): string {
  const mealGroups = groups.filter((g) => g.mealType === mealType);
  if (mealGroups.length === 0) {
    return `${dateStr} ${MEAL_LABELS[mealType]}暂无饮食记录。`;
  }
  const summary = sumDishGroups(mealGroups);
  const lines: string[] = [
    `## ${dateStr} ${MEAL_LABELS[mealType]}汇总`,
    `本餐总计：${summary.calories} kcal | 蛋白质 ${summary.protein}g | 脂肪 ${summary.fat}g | 碳水 ${summary.carbs}g | 钠 ${summary.sodium}mg`,
    '',
  ];
  for (const g of mealGroups) {
    lines.push(buildDishMarkdown(g));
    lines.push('');
  }
  return lines.join('\n');
}

export function buildDayMarkdown(
  dateStr: string,
  groups: DishGroup[],
  goals: UserGoals
): string {
  const lines: string[] = [
    `## ${dateStr} 全天饮食记录`,
    `用户每日目标参考：热量 ${goals.dailyCalories} kcal | 蛋白质 ${goals.dailyProtein}g | 脂肪 ${goals.dailyFat}g | 碳水 ${goals.dailyCarbs}g | 控钠上限 ${goals.dailySodium}mg`,
  ];

  if (groups.length === 0) {
    lines.push('\n当天目前还没有记录任何餐食。');
    return lines.join('\n');
  }

  const total = sumDishGroups(groups);
  lines.push(
    `当日已摄入总计：${total.calories} kcal | 蛋白质 ${total.protein}g | 脂肪 ${total.fat}g | 碳水 ${total.carbs}g | 钠 ${total.sodium}mg\n`
  );

  for (const mt of MEAL_ORDER) {
    const mealGroups = groups.filter((g) => g.mealType === mt);
    if (mealGroups.length === 0) continue;
    const ms = sumDishGroups(mealGroups);
    lines.push(
      `### 【${MEAL_LABELS[mt]}】小计 ${ms.calories} kcal（P:${ms.protein}g / F:${ms.fat}g / C:${ms.carbs}g / 钠:${ms.sodium}mg）`
    );
    for (const g of mealGroups) {
      if (g.isSingleItem && g.items.length === 1) {
        const it = g.items[0];
        lines.push(
          `- [单品] ${it.ingredientName} ${it.grams}${it.unitLabel}：${it.calories} kcal（P:${it.protein}g, F:${it.fat}g, C:${it.carbs}g, 钠:${it.sodium}mg）`
        );
      } else {
        const gs = sumMealItems(g.items);
        lines.push(
          `- [菜品] ${g.name}（共 ${gs.calories} kcal, 钠 ${gs.sodium}mg）：` +
            g.items
              .map(
                (it) =>
                  `${it.ingredientName} ${it.grams}${it.unitLabel}(${it.calories}kcal/钠${it.sodium}mg)`
              )
              .join(' + ')
        );
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}
