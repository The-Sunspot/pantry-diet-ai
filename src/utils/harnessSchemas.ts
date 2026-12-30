export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

export const HARNESS_TOOL_LABELS: Record<string, string> = {
  search_chat_history: '检索历史对话记忆',
  read_chat_session: '读取历史会话全文',
  get_meals_by_date_range: '查询饮食与营养记录',
  add_meal_dishes: '新增餐食记录',
  modify_meal_records: '修改/删除已记餐食',
  list_memos: '查看随手备忘',
  add_memo: '新增随手备忘',
  update_memo: '修改备忘内容或状态',
  delete_memo: '删除随手备忘',
  list_pantry_ingredients: '查询厨房食材调料库',
  upsert_pantry_ingredient: '新增/更新厨房食材',
  delete_pantry_ingredient: '删除厨房食材至回收站',
  list_saved_recipes: '查看常用自制菜谱',
  upsert_saved_recipe: '新增/更新常用菜谱',
  delete_saved_recipe: '删除常用菜谱至回收站',
  manage_recycle_bin: '查看/恢复回收站项目',
  get_body_and_goal_status: '查询体重趋势与动态目标',
  log_or_delete_body_weight: '记录/删除体重体脂数据',
  update_body_profile_or_goals: '修改身体档案或运动档位',
  navigate_app_view: '切换应用日期或页面',
};

/**
 * 全软件开放的统一 AI Tool Harness 接口定义（覆盖饮食、备忘、厨房、菜谱、回收站、身体趋势、动态目标与跨会话历史记忆）
 */
export const HARNESS_TOOLS: OpenAIToolDefinition[] = [
  // ==================== 1. 跨会话历史记忆 ====================
  {
    type: 'function',
    function: {
      name: 'search_chat_history',
      description:
        '搜索用户过往的历史 AI 聊天会话与对话消息片段（支持按关键词、开始日期、结束日期检索，如查找“昨天聊晚饭的历史会话”）。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选搜索关键词（如“晚饭”、“食谱”、“蚝油”），留空则按日期列出全部历史会话',
          },
          startDate: {
            type: 'string',
            description: '可选起始日期 YYYY-MM-DD',
          },
          endDate: {
            type: 'string',
            description: '可选结束日期 YYYY-MM-DD',
          },
          limit: {
            type: 'number',
            description: '返回会话数量上限，默认 8',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_chat_session',
      description:
        '根据 sessionId 读取某一次历史 AI 会话的完整多轮对话记录。',
      parameters: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '通过 search_chat_history 查到的历史会话 ID',
          },
        },
        required: ['sessionId'],
      },
    },
  },

  // ==================== 2. 饮食记录查询、新增、修改与删除 ====================
  {
    type: 'function',
    function: {
      name: 'get_meals_by_date_range',
      description:
        '读取任意日期区间（单日、昨天、本周、本月）的饮食记录明细（包含早/午/晚/加餐每道菜的 groupId、配料 itemId、克数）以及每日热量、蛋白质、脂肪、碳水、钠汇总。在复盘饮食或修改某天餐食前应先调用此工具获取真实记录与 ID。',
      parameters: {
        type: 'object',
        properties: {
          startDate: {
            type: 'string',
            description: '起始日期 YYYY-MM-DD',
          },
          endDate: {
            type: 'string',
            description: '结束日期 YYYY-MM-DD（查单日则与 startDate 相同）',
          },
        },
        required: ['startDate', 'endDate'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_meal_dishes',
      description:
        '向指定日期（默认今天，也可指定任意 YYYY-MM-DD）的早餐(breakfast)、午餐(lunch)、晚餐(dinner)或加餐(snack)新增一道或多道菜品/单品。会自动优先按食材名称匹配厨房食材库营养数据。',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: '目标日期 YYYY-MM-DD',
          },
          dishes: {
            type: 'array',
            description: '要新增的菜品或单品列表',
            items: {
              type: 'object',
              properties: {
                mealType: {
                  type: 'string',
                  enum: ['breakfast', 'lunch', 'dinner', 'snack'],
                  description: '餐次：breakfast / lunch / dinner / snack',
                },
                name: {
                  type: 'string',
                  description: '菜名或食物名称（如“西红柿炒鸡蛋”、“东北大米”）',
                },
                isSingleItem: {
                  type: 'boolean',
                  description: '是否为单一食材（一道多配料的炒菜填 false，单独米饭/牛奶填 true）',
                },
                note: {
                  type: 'string',
                  description: '可选备注',
                },
                items: {
                  type: 'array',
                  description: '组成该菜品的食材与调料克数列表',
                  items: {
                    type: 'object',
                    properties: {
                      ingredientId: {
                        type: 'string',
                        description: '可选厨房食材 ID（若不确定可省略，系统会按名称自动匹配厨房库）',
                      },
                      ingredientName: {
                        type: 'string',
                        description: '食材或调料名称',
                      },
                      grams: {
                        type: 'number',
                        description: '摄入克数或毫升数 (> 0)',
                      },
                      unitLabel: {
                        type: 'string',
                        enum: ['g', 'ml'],
                      },
                      caloriesPer100: {
                        type: 'number',
                        description: '每100g/ml热量(kcal)，若未命中厨房库时作为兜底',
                      },
                      proteinPer100: { type: 'number' },
                      fatPer100: { type: 'number' },
                      carbsPer100: { type: 'number' },
                      sodiumPer100: {
                        type: 'number',
                        description: '每100g/ml钠含量(mg)',
                      },
                    },
                    required: ['ingredientName', 'grams'],
                  },
                },
              },
              required: ['mealType', 'name', 'items'],
            },
          },
        },
        required: ['date', 'dishes'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'modify_meal_records',
      description:
        '修改或删除指定日期已记录的餐食（请先通过 get_meals_by_date_range 查出真实的 groupId 和 itemId）。支持改配料克数、往已有菜里补加漏记调料/食材、改菜名或换餐次、删除单项配料、删除整道菜。',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: '目标日期 YYYY-MM-DD',
          },
          mutations: {
            type: 'array',
            description: '要执行的变更操作数组',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  enum: [
                    'update_item_grams',
                    'add_item_to_group',
                    'rename_group',
                    'delete_item',
                    'delete_group',
                  ],
                },
                groupId: {
                  type: 'string',
                  description: '目标菜品 groupId（add_item_to_group / rename_group / delete_group 必填）',
                },
                itemId: {
                  type: 'string',
                  description: '目标配料 itemId（update_item_grams / delete_item 必填）',
                },
                newGrams: {
                  type: 'number',
                  description: 'update_item_grams 时的新克数',
                },
                newName: {
                  type: 'string',
                  description: 'rename_group 时的新菜名',
                },
                newMealType: {
                  type: 'string',
                  enum: ['breakfast', 'lunch', 'dinner', 'snack'],
                  description: 'rename_group 时可选移动到的新餐次',
                },
                ingredientName: {
                  type: 'string',
                  description: 'add_item_to_group 时补加的配料/调料名称（如“蚝油”）',
                },
                grams: {
                  type: 'number',
                  description: 'add_item_to_group 时补加的克数',
                },
                unitLabel: {
                  type: 'string',
                  enum: ['g', 'ml'],
                },
                caloriesPer100: { type: 'number' },
                proteinPer100: { type: 'number' },
                fatPer100: { type: 'number' },
                carbsPer100: { type: 'number' },
                sodiumPer100: { type: 'number' },
                description: {
                  type: 'string',
                  description: '简短描述本次修改内容',
                },
              },
              required: ['op'],
            },
          },
        },
        required: ['date', 'mutations'],
      },
    },
  },

  // ==================== 3. 随手备忘录全套管理 ====================
  {
    type: 'function',
    function: {
      name: 'list_memos',
      description: '查看指定日期或日期区间的「随手备忘」列表。',
      parameters: {
        type: 'object',
        properties: {
          startDate: {
            type: 'string',
            description: '起始日期 YYYY-MM-DD',
          },
          endDate: {
            type: 'string',
            description: '结束日期 YYYY-MM-DD',
          },
          onlyUnconverted: {
            type: 'boolean',
            description: '是否只看尚未整理为饮食记录的备忘，默认 false',
          },
        },
        required: ['startDate', 'endDate'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_memo',
      description: '新增一条「随手备忘」。',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: '日期 YYYY-MM-DD',
          },
          content: {
            type: 'string',
            description: '备忘文字内容',
          },
        },
        required: ['date', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_memo',
      description: '修改某条「随手备忘」的文字内容或已整理状态（isConverted）。',
      parameters: {
        type: 'object',
        properties: {
          memoId: {
            type: 'string',
            description: '通过 list_memos 查到的备忘 ID',
          },
          content: {
            type: 'string',
            description: '可选新文字内容',
          },
          isConverted: {
            type: 'boolean',
            description: '可选：标记为已整理入账(true)或待整理(false)',
          },
        },
        required: ['memoId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_memo',
      description: '删除指定 ID 的「随手备忘」。',
      parameters: {
        type: 'object',
        properties: {
          memoId: {
            type: 'string',
            description: '要删除的备忘 ID',
          },
        },
        required: ['memoId'],
      },
    },
  },

  // ==================== 4. 我的厨房食材库、常用菜谱与回收站 ====================
  {
    type: 'function',
    function: {
      name: 'list_pantry_ingredients',
      description: '搜索或列出「我的厨房」现有的食材与调料库（包含每100g营养成分表、钠含量、置顶状态）。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选名称或品牌过滤词',
          },
          category: {
            type: 'string',
            enum: [
              'all',
              'staple',
              'protein',
              'veg_fruit',
              'seasoning',
              'snack_drink',
              'other',
            ],
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'upsert_pantry_ingredient',
      description: '向「我的厨房」新增食材/调料，或传入 id 更新已有厨房食材的名称、营养成分表、默认克数或置顶状态。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '修改已有食材时传入其 id；新增食材时省略',
          },
          name: { type: 'string', description: '食材或调料名称' },
          brandOrNote: { type: 'string', description: '品牌或备注说明' },
          category: {
            type: 'string',
            enum: [
              'staple',
              'protein',
              'veg_fruit',
              'seasoning',
              'snack_drink',
              'other',
            ],
          },
          unitLabel: { type: 'string', enum: ['g', 'ml'] },
          defaultGrams: { type: 'number', description: '默认单次用量(g/ml)' },
          caloriesPer100: { type: 'number', description: '每100g/ml热量(kcal)' },
          proteinPer100: { type: 'number', description: '每100g/ml蛋白质(g)' },
          fatPer100: { type: 'number', description: '每100g/ml脂肪(g)' },
          carbsPer100: { type: 'number', description: '每100g/ml碳水(g)' },
          sodiumPer100: { type: 'number', description: '每100g/ml钠含量(mg)' },
          isPinned: { type: 'boolean', description: '是否置顶常用' },
        },
        required: ['name', 'caloriesPer100'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_pantry_ingredient',
      description: '删除厨房中的指定食材（软删除移入回收站，保留 3 天）。',
      parameters: {
        type: 'object',
        properties: {
          ingredientId: { type: 'string', description: '厨房食材 ID' },
        },
        required: ['ingredientId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_saved_recipes',
      description: '查看所有「常用自制菜谱」模板及其配料组成。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'upsert_saved_recipe',
      description: '新增或修改一个「常用自制菜谱」模板。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '修改已有菜谱时传入其 id；新建菜谱时省略',
          },
          name: { type: 'string', description: '菜谱名称' },
          note: { type: 'string', description: '做法或控卡备注' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                ingredientName: { type: 'string' },
                grams: { type: 'number' },
                unitLabel: { type: 'string', enum: ['g', 'ml'] },
                caloriesPer100: { type: 'number' },
                proteinPer100: { type: 'number' },
                fatPer100: { type: 'number' },
                carbsPer100: { type: 'number' },
                sodiumPer100: { type: 'number' },
              },
              required: ['ingredientName', 'grams'],
            },
          },
        },
        required: ['name', 'items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_saved_recipe',
      description: '删除指定「常用自制菜谱」（移入回收站）。',
      parameters: {
        type: 'object',
        properties: {
          recipeId: { type: 'string' },
        },
        required: ['recipeId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_recycle_bin',
      description: '查看厨房回收站中的已删食材/菜谱，或将误删项从回收站恢复。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'restore'],
            description: 'list 为列出回收站内容；restore 为恢复指定项目',
          },
          kind: {
            type: 'string',
            enum: ['ingredient', 'recipe'],
            description: 'restore 时必填：恢复的是食材还是菜谱',
          },
          id: {
            type: 'string',
            description: 'restore 时必填：项目 ID',
          },
        },
        required: ['action'],
      },
    },
  },

  // ==================== 5. 身体趋势、体重体脂与动态目标管理 ====================
  {
    type: 'function',
    function: {
      name: 'get_body_and_goal_status',
      description:
        '查询用户身体档案（身高、年龄、性别、目标体重、减脂速率）、当日动态热量与碳水计算推导算式、近期体重/体脂率/去水肿平滑趋势记录，以及水钠潴留与真实代谢反推诊断。',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: '可选查询某天的休息日/运动日目标状态 YYYY-MM-DD',
          },
          limitRecords: {
            type: 'number',
            description: '返回最近多少条称重记录，默认 14',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'log_or_delete_body_weight',
      description: '记录某天的新体重（单位 kg，可选附带体脂率 %），或删除某条错误体重记录。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['log', 'delete'],
          },
          date: {
            type: 'string',
            description: 'log 时的日期 YYYY-MM-DD',
          },
          weightKg: {
            type: 'number',
            description: 'log 时的体重（千克 kg，若用户说的是“斤”请先除以 2 转为 kg）',
          },
          bodyFatPct: {
            type: 'number',
            description: 'log 时可选的体脂率百分数（如 21.3）',
          },
          note: {
            type: 'string',
            description: '可选备注',
          },
          recordId: {
            type: 'string',
            description: 'delete 时要删除的体重记录 ID',
          },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_body_profile_or_goals',
      description:
        '修改用户的身体档案参数（身高、年龄、性别、初始/目标体重、日常活动档位、每周减重速率、蛋白/脂肪系数、运动日加餐热量、自动动态同步开关、每日控钠上限），或将指定日期设为「休息日(rest) / 运动日(workout)」。',
      parameters: {
        type: 'object',
        properties: {
          sex: { type: 'string', enum: ['male', 'female'] },
          age: { type: 'number' },
          heightCm: { type: 'number' },
          initialWeightKg: { type: 'number' },
          targetWeightKg: { type: 'number' },
          activityLevel: {
            type: 'string',
            enum: ['sedentary', 'light', 'moderate', 'active'],
          },
          weeklyLossRateKg: {
            type: 'number',
            description: '每周减重公斤数（0 ~ 1.0，如 0.5）',
          },
          proteinPerKg: { type: 'number' },
          fatPerKg: { type: 'number' },
          workoutExtraKcal: { type: 'number' },
          autoSyncGoals: { type: 'boolean' },
          dailySodiumGoalMg: {
            type: 'number',
            description: '可选修改每日控钠上限(mg)',
          },
          trainingModeDate: {
            type: 'string',
            description: '可选：要设置休息日/运动日档位的日期 YYYY-MM-DD',
          },
          trainingMode: {
            type: 'string',
            enum: ['rest', 'workout'],
            description: 'rest(休息日) 或 workout(运动日)',
          },
        },
      },
    },
  },

  // ==================== 6. 应用视图跳转辅助 ====================
  {
    type: 'function',
    function: {
      name: 'navigate_app_view',
      description: '当用户要求跳转到某一天或打开某个功能页时，切换 App 当前选中的日期或底部导航页。',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: '可选切换到的日期 YYYY-MM-DD',
          },
          tab: {
            type: 'string',
            enum: ['daily', 'memo', 'body', 'kitchen', 'settings'],
            description: '可选切换到的底部 Tab：daily(饮食日历) / memo(随手备忘) / body(身体趋势) / kitchen(我的厨房) / settings(AI与设置)',
          },
        },
      },
    },
  },
];
