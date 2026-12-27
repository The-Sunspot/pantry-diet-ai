import { File } from 'expo-file-system';
import {
  getProviderApiKey,
  loadCachedRemoteCatalog,
  recordApiUsageLog,
  saveCachedRemoteCatalog,
} from '../db/database';
import {
  AIModelRecommendation,
  AIProviderConfig,
  AIRoutingConfig,
  BatchIngredientReviewItem,
  BatchRecognizeResponse,
  ChatContextScope,
  ChatMessage,
  DayMealMutationOp,
  DishGroup,
  DraftDishGroup,
  Ingredient,
  IngredientCategory,
  MEAL_LABELS,
  MealType,
  ParsedIngredientResult,
  ParsedMealDraft,
  ProviderRemoteAccountInfo,
  RecipeTemplateItem,
  RemoteModelMeta,
  RoutableTaskSlot,
  SavedRecipe,
  TaskModelBinding,
} from '../types/models';
import { generateId, round0, round1 } from '../utils/nutrition';

export function normalizeBaseUrl(rawUrl: string): string {
  let u = rawUrl.trim().replace(/\/+$/, '');
  if (u.endsWith('/chat/completions')) {
    u = u.slice(0, -'/chat/completions'.length);
  }
  return u;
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

function stripThinkingAndExtractJson(rawText: string): any {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const fencedMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : withoutThink;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    const firstBracket = candidate.indexOf('[');
    const lastBracket = candidate.lastIndexOf(']');

    if (
      firstBrace !== -1 &&
      lastBrace > firstBrace &&
      (firstBracket === -1 || firstBrace < firstBracket)
    ) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      return JSON.parse(candidate.slice(firstBracket, lastBracket + 1));
    }
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(
      `模型返回内容无法解析为 JSON：${withoutThink.slice(0, 120)}`
    );
  }
}

async function resolveProviderAndKey(
  providers: AIProviderConfig[],
  binding: TaskModelBinding
): Promise<{ provider: AIProviderConfig; apiKey: string; model: string }> {
  const provider =
    providers.find((p) => p.id === binding.providerId) || providers[0];
  if (!provider) {
    throw new Error(
      '尚未配置任何 AI 服务商，请先前往「AI 与设置」页添加服务商与 API Key'
    );
  }
  const apiKey = await getProviderApiKey(provider.id);
  if (!apiKey) {
    throw new Error(
      `服务商「${provider.name}」尚未填写 API Key，请前往「AI 与设置」页填入 Key 后重试`
    );
  }
  const model = binding.model.trim() || provider.models[0];
  if (!model) {
    throw new Error(`尚未为服务商「${provider.name}」指定模型名称`);
  }
  return { provider, apiKey, model };
}

// ==================== 用量计费与统一兜底调用核心 ====================

async function estimateAndRecordUsage(params: {
  providerId: string;
  model: string;
  taskType: string;
  usageObj: any;
}): Promise<void> {
  const { providerId, model, taskType, usageObj } = params;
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
    taskType,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
  });
}

async function callChatWithFallback(params: {
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  primaryBinding: TaskModelBinding;
  taskType: string;
  messages: any[];
  temperature?: number;
  maxTokens?: number;
}): Promise<{ content: string; modelLabel: string; usedFallback: boolean }> {
  const {
    providers,
    routing,
    primaryBinding,
    taskType,
    messages,
    temperature = 0.2,
    maxTokens,
  } = params;

  const executeOnce = async (binding: TaskModelBinding) => {
    const { provider, apiKey, model } = await resolveProviderAndKey(
      providers,
      binding
    );
    const baseUrl = normalizeBaseUrl(provider.baseUrl);
    const body: any = {
      model,
      temperature,
      messages,
    };
    if (maxTokens) body.max_tokens = maxTokens;

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(baseUrl, apiKey),
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`(${res.status}) ${errText.slice(0, 180)}`);
    }

    const data = await res.json();
    await estimateAndRecordUsage({
      providerId: provider.id,
      model,
      taskType,
      usageObj: data?.usage,
    });

    const content = String(data?.choices?.[0]?.message?.content || '');
    return {
      content,
      modelLabel: `${provider.name.split(' ')[0]} · ${model}`,
    };
  };

  try {
    const ok = await executeOnce(primaryBinding);
    return { ...ok, usedFallback: false };
  } catch (primaryErr: any) {
    const fb = routing.fallback;
    const isSame =
      fb &&
      fb.providerId === primaryBinding.providerId &&
      fb.model === primaryBinding.model;

    if (!fb || isSame) {
      throw new Error(`模型请求失败 ${primaryErr?.message || ''}`);
    }

    try {
      const fallbackOk = await executeOnce(fb);
      return {
        content: fallbackOk.content,
        modelLabel: `${fallbackOk.modelLabel} (兜底接管)`,
        usedFallback: true,
      };
    } catch (fbErr: any) {
      throw new Error(
        `主模型与兜底模型均调用失败。主模型错误: ${primaryErr?.message}；兜底错误: ${fbErr?.message}`
      );
    }
  }
}

// ==================== 服务商云端模型目录拉取 & 真实账单查询 ====================

export async function fetchProviderModelsCatalog(
  provider: AIProviderConfig,
  explicitApiKey?: string
): Promise<RemoteModelMeta[]> {
  const apiKey =
    explicitApiKey !== undefined
      ? explicitApiKey.trim()
      : await getProviderApiKey(provider.id);
  const baseUrl = normalizeBaseUrl(provider.baseUrl);

  const headers: Record<string, string> = apiKey
    ? buildAuthHeaders(baseUrl, apiKey)
    : {};

  const res = await fetch(`${baseUrl}/models`, {
    method: 'GET',
    headers,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`拉取模型目录失败 (${res.status}): ${errText.slice(0, 160)}`);
  }

  const data = await res.json();
  const list: any[] = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data)
    ? data
    : [];

  const catalog: RemoteModelMeta[] = list
    .map((m): RemoteModelMeta | null => {
      const id = typeof m === 'string' ? m : m?.id;
      if (!id || typeof id !== 'string') return null;
      const pPrompt = Number(m?.pricing?.prompt);
      const pComp = Number(m?.pricing?.completion);
      return {
        id,
        name: typeof m?.name === 'string' ? m.name : id,
        modality:
          typeof m?.architecture?.modality === 'string'
            ? m.architecture.modality
            : undefined,
        promptPricePerM:
          Number.isFinite(pPrompt) && pPrompt >= 0
            ? round1(pPrompt * 1_000_000 * 100) / 100
            : undefined,
        completionPricePerM:
          Number.isFinite(pComp) && pComp >= 0
            ? round1(pComp * 1_000_000 * 100) / 100
            : undefined,
        contextLength: Number(m?.context_length) || undefined,
      };
    })
    .filter((x): x is RemoteModelMeta => x !== null);

  if (catalog.length === 0) {
    throw new Error(
      '接口未返回模型目录（部分平台如火山方舟需手动填写推理接入点 ep-xxx 或模型名）'
    );
  }

  await saveCachedRemoteCatalog(provider.id, catalog);
  return catalog;
}

export async function fetchProviderAccountStats(
  provider: AIProviderConfig,
  explicitApiKey?: string
): Promise<ProviderRemoteAccountInfo | null> {
  const apiKey =
    explicitApiKey !== undefined
      ? explicitApiKey.trim()
      : await getProviderApiKey(provider.id);
  if (!apiKey) return null;

  const baseUrl = normalizeBaseUrl(provider.baseUrl);
  const headers = buildAuthHeaders(baseUrl, apiKey);

  if (baseUrl.includes('openrouter.ai')) {
    const [keyRes, creditsRes] = await Promise.all([
      fetch(`${baseUrl}/key`, { headers }).catch(() => null),
      fetch(`${baseUrl}/credits`, { headers }).catch(() => null),
    ]);

    let keyData: any = null;
    let creditsData: any = null;
    if (keyRes && keyRes.ok) {
      const j = await keyRes.json();
      keyData = j?.data || j;
    }
    if (creditsRes && creditsRes.ok) {
      const j = await creditsRes.json();
      creditsData = j?.data || j;
    }

    if (keyData || creditsData) {
      const totalCredits = Number(creditsData?.total_credits);
      const totalCreditsUsage = Number(creditsData?.total_usage);
      const remainingFromCredits =
        Number.isFinite(totalCredits) && Number.isFinite(totalCreditsUsage)
          ? Math.max(0, totalCredits - totalCreditsUsage)
          : null;
      const limitRemaining =
        typeof keyData?.limit_remaining === 'number'
          ? keyData.limit_remaining
          : remainingFromCredits;

      return {
        providerId: provider.id,
        currency: 'USD',
        totalUsage:
          typeof keyData?.usage === 'number'
            ? keyData.usage
            : Number.isFinite(totalCreditsUsage)
            ? totalCreditsUsage
            : undefined,
        todayUsage:
          typeof keyData?.usage_daily === 'number'
            ? keyData.usage_daily
            : undefined,
        monthlyUsage:
          typeof keyData?.usage_monthly === 'number'
            ? keyData.usage_monthly
            : undefined,
        remainingBalance: limitRemaining,
        label: keyData?.label || undefined,
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  if (baseUrl.includes('siliconflow.cn')) {
    const res = await fetch(`${baseUrl}/user/info`, { headers }).catch(
      () => null
    );
    if (res && res.ok) {
      const j = await res.json();
      const d = j?.data;
      if (d) {
        return {
          providerId: provider.id,
          currency: 'CNY',
          remainingBalance: Number(d.totalBalance ?? d.balance ?? 0),
          label: d.name || d.email || undefined,
          fetchedAt: new Date().toISOString(),
        };
      }
    }
  }

  try {
    const subRes = await fetch(`${baseUrl}/dashboard/billing/subscription`, {
      headers,
    });
    if (subRes.ok) {
      const subJson = await subRes.json();
      if (typeof subJson?.hard_limit_usd === 'number') {
        const now = new Date();
        const start = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
        const end = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const usageRes = await fetch(
          `${baseUrl}/dashboard/billing/usage?start_date=${start}&end_date=${end}`,
          { headers }
        ).catch(() => null);
        let usedUsd: number | undefined;
        if (usageRes && usageRes.ok) {
          const uj = await usageRes.json();
          if (typeof uj?.total_usage === 'number') {
            usedUsd = uj.total_usage / 100;
          }
        }
        return {
          providerId: provider.id,
          currency: 'USD',
          monthlyUsage: usedUsd,
          remainingBalance:
            usedUsd !== undefined
              ? Math.max(0, subJson.hard_limit_usd - usedUsd)
              : subJson.hard_limit_usd,
          fetchedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    // ignore unsupported billing endpoint
  }

  return null;
}

export async function testProviderChatConnection(
  provider: AIProviderConfig,
  model: string,
  explicitApiKey?: string
): Promise<string> {
  const apiKey =
    explicitApiKey !== undefined
      ? explicitApiKey.trim()
      : await getProviderApiKey(provider.id);
  if (!apiKey) {
    throw new Error('请先填写 API Key');
  }
  const baseUrl = normalizeBaseUrl(provider.baseUrl);
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(baseUrl, apiKey),
    },
    body: JSON.stringify({
      model: model.trim(),
      messages: [{ role: 'user', content: '请回复“连接正常”四个字。' }],
      max_tokens: 32,
      temperature: 0.1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`请求失败 (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  await estimateAndRecordUsage({
    providerId: provider.id,
    model: model.trim(),
    taskType: 'test_connection',
    usageObj: data?.usage,
  });
  const reply = data?.choices?.[0]?.message?.content || '';
  return (
    String(reply).replace(/<think>[\s\S]*?<\/think>/gi, '').trim() || '连接成功'
  );
}

// ==================== AI 智能选模管家 ====================

export async function recommendModelsWithAIAsync(params: {
  userWish: string;
  targetProviderId: string;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<AIModelRecommendation[]> {
  const { userWish, targetProviderId, providers, routing } = params;
  const targetProvider =
    providers.find((p) => p.id === targetProviderId) || providers[0];
  if (!targetProvider) {
    throw new Error('未找到目标服务商');
  }

  let catalog = await loadCachedRemoteCatalog(targetProvider.id);
  if (catalog.length === 0) {
    catalog = await fetchProviderModelsCatalog(targetProvider);
  }

  const isOpenRouter = targetProvider.baseUrl.includes('openrouter.ai');

  const cleanCatalog = catalog
    .filter((m) => !m.id.endsWith(':batch') && !m.id.endsWith(':tee'))
    .filter((m) => {
      if (
        isOpenRouter &&
        !/openai|claude|anthropic|gemini|google|御三家/i.test(userWish)
      ) {
        if (/^(openai|anthropic|google)\//i.test(m.id)) return false;
      }
      return true;
    })
    .slice(0, 140)
    .map((m) => ({
      id: m.id,
      mod: m.modality || 'text->text',
      inUsdPerM: m.promptPricePerM ?? '?',
      outUsdPerM: m.completionPricePerM ?? '?',
    }));

  const systemPrompt = `你是一位精通大模型选型与成本优化的 AI 架构管家。用户正在为自己的饮食记录 App 挑选合适的模型。
当前目标服务商：「${targetProvider.name}」。
请从下方【该服务商实时拉取的最新可用模型目录】中，根据用户的诉求挑选 3 到 5 个最契合的模型（严禁编造不在目录里的 modelId！）。

【App 内的五个可绑定场景 targetSlot 枚举】：
- \`"fallback"\`：系统基座兜底模型（要求极度稳定、便宜、响应快，如 DeepSeek V4.1 Flash 系列）
- \`"vision"\`：拍照识营养成分表（必须 \`mod\` 中包含 \`image\`！）
- \`"fastParse"\`：一句话语音记餐 JSON 解析（要求速度快、性价比高）
- \`"deepAnalysis"\`：AI 营养与食谱顾问（要求推理分析强、文笔好，如 Grok 4.7 / Qwen4 Max / DeepSeek V4 Pro）
- \`"stt"\`：多模态语音转文字（若在 OpenRouter 走多模态音频直传，必须 \`mod\` 中包含 \`audio\`，如 \`qwen/qwen3.8-omni-flash\`；若是硅基流动可推 \`FunAudioLLM/SenseVoiceSmall\`）

${isOpenRouter ? '【重要提醒】：用户使用中国大陆支付方式在 OpenRouter 消费，无法调用 OpenAI / Anthropic / Google 御三家受限模型，请优先从 DeepSeek (如 v4.1-flash / v4-pro)、千问 Qwen (如 qwen4-max / qwen4-35b-a3b / qwen3.8-omni-flash)、xAI Grok (如 grok-4.7 / grok-4.3) 等无限制高水平模型中推荐！' : ''}

【实时可用模型目录】：
${JSON.stringify(cleanCatalog)}

请严格只输出如下 JSON 数组格式，不要输出任何额外文字：
[
  {
    "modelId": "目录中真实存在的完整 id",
    "targetSlot": "vision",
    "displayName": "简明易懂的模型展示名",
    "priceTag": "例如：$0.02/M 输入 · 支持识图",
    "reason": "一句话说明为什么推荐它用于该场景"
  }
]`;

  const { content } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: routing.fallback,
    taskType: 'model_recommend',
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content:
          userWish.trim() ||
          '请帮我为拍照识图、日常快速记餐、深度食谱分析和语音各推荐一个最新高性价比模型',
      },
    ],
  });

  const parsed = stripThinkingAndExtractJson(content);
  const arr: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.recommendations)
    ? parsed.recommendations
    : [];

  const validSlots: RoutableTaskSlot[] = [
    'fallback',
    'vision',
    'fastParse',
    'deepAnalysis',
    'stt',
  ];

  return arr
    .filter((item) => typeof item?.modelId === 'string' && item.modelId.trim())
    .map((item) => ({
      modelId: String(item.modelId).trim(),
      providerId: targetProvider.id,
      targetSlot: validSlots.includes(item.targetSlot)
        ? item.targetSlot
        : 'fastParse',
      displayName: String(item.displayName || item.modelId).trim(),
      priceTag: String(item.priceTag || '').trim(),
      reason: String(item.reason || '').trim(),
    }));
}

// ==================== 1. 语音转文字 ====================

export async function transcribeAudioAsync(
  audioUri: string,
  providers: AIProviderConfig[],
  routing: AIRoutingConfig
): Promise<string> {
  const sttBinding = routing.stt;
  let resolved: { provider: AIProviderConfig; apiKey: string; model: string };

  try {
    resolved = await resolveProviderAndKey(providers, sttBinding);
  } catch (primaryErr) {
    const fallbackBinding = routing.fallback;
    if (fallbackBinding.providerId !== sttBinding.providerId) {
      const fb = await resolveProviderAndKey(providers, fallbackBinding);
      return transcribeViaMultimodalChat(
        audioUri,
        fb.provider,
        fb.apiKey,
        'qwen/qwen3.8-omni-flash'
      );
    }
    throw primaryErr;
  }

  if (sttBinding.mode === 'chat_input_audio') {
    return transcribeViaMultimodalChat(
      audioUri,
      resolved.provider,
      resolved.apiKey,
      resolved.model
    );
  }

  const baseUrl = normalizeBaseUrl(resolved.provider.baseUrl);
  const extMatch = audioUri.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
  const ext = (extMatch ? extMatch[1] : 'm4a').toLowerCase();
  const mimeMap: Record<string, string> = {
    m4a: 'audio/m4a',
    mp4: 'audio/mp4',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    webm: 'audio/webm',
    caf: 'audio/x-caf',
  };

  const formData = new FormData();
  formData.append('file', {
    uri: audioUri,
    name: `speech.${ext}`,
    type: mimeMap[ext] || 'audio/m4a',
  } as any);
  formData.append('model', resolved.model);

  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      ...buildAuthHeaders(baseUrl, resolved.apiKey),
    },
    body: formData,
  });

  if (!res.ok) {
    if (res.status === 404 || res.status === 405) {
      const omniModel = baseUrl.includes('openrouter.ai')
        ? 'qwen/qwen3.8-omni-flash'
        : resolved.model;
      return await transcribeViaMultimodalChat(
        audioUri,
        resolved.provider,
        resolved.apiKey,
        omniModel
      );
    }
    const errText = await res.text();
    throw new Error(`语音识别失败 (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const text = (data?.text || '').trim();
  if (!text) {
    throw new Error('未识别到清晰语音，请靠近麦克风重试');
  }
  return text;
}

async function transcribeViaMultimodalChat(
  audioUri: string,
  provider: AIProviderConfig,
  apiKey: string,
  model: string
): Promise<string> {
  const file = new File(audioUri);
  const base64Audio = await file.base64();
  const extMatch = audioUri.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
  const format = (extMatch ? extMatch[1] : 'm4a').toLowerCase();
  const baseUrl = normalizeBaseUrl(provider.baseUrl);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(baseUrl, apiKey),
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '请将这段中文语音准确转写为纯文本（涉及食材名、克数 g、毫升 ml、调料名称请准确写出）。只输出转写后的文字本身，不要输出任何额外解释。',
            },
            {
              type: 'input_audio',
              input_audio: {
                data: base64Audio,
                format:
                  format === 'm4a' ? 'm4a' : format === 'mp3' ? 'mp3' : 'wav',
              },
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `多模态语音转写失败 (${res.status})，OpenRouter 推荐将语音模型设为 qwen/qwen3.8-omni-flash，或配置硅基流动 FunAudioLLM/SenseVoiceSmall。详情: ${errText.slice(0, 140)}`
    );
  }

  const data = await res.json();
  await estimateAndRecordUsage({
    providerId: provider.id,
    model,
    taskType: 'stt_audio',
    usageObj: data?.usage,
  });

  const text = String(data?.choices?.[0]?.message?.content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (!text) {
    throw new Error('未能从语音中提取到文字');
  }
  return text;
}

// ==================== 2. 单品 & 多图多食材批量识别分类去重引擎 ====================

export async function recognizeIngredientsBatchFromMediaAsync(params: {
  imagesBase64: string[]; // 支持 0 ~ 8 张图（单图多食材 / 多图正反面配对 / 纯自然语言批量列举）
  voiceOrTextHint: string;
  existingIngredients: Ingredient[];
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<BatchRecognizeResponse> {
  const {
    imagesBase64,
    voiceOrTextHint,
    existingIngredients,
    providers,
    routing,
  } = params;
  const binding = imagesBase64.length > 0 ? routing.vision : routing.fastParse;

  const existingBrief = existingIngredients.map((i) => ({
    id: i.id,
    name: i.name,
  }));

  const systemPrompt = `你是一位严谨的中国食品营养标签解析专家与食材管家。用户正在向自己的“私厨专属食材库”录入新采购的一批（或单个）食材与调料。
用户可能上传了【若干张照片】（可能一张合照里有多个食材，也可能一张是某商品正面品牌名、另一张是它的背面营养成分表，也可能多张图对应多件商品），并附带了一段【自然语言语音/文字说明】。

请你发挥强大的多图综合理解能力，一次性完成【识别提取 + 过滤非食材杂物 + 跨图配对合并去重 + 自动分类 + 千焦转大卡换算 + 与现有厨房库比对查重】：

【核心规则】：
1. **保留真正食材并跨图去重合并**：
   - 忽略照片背景中的非食材杂物（如购物袋、桌面、餐具、厨房纸、发票非食品项等，或用户口头指明忽略的东西）。
   - 如果图 1 是某款大米正面袋子，图 2 是同一款大米的背面营养成分表，**必须将它们合并为 1 条食材记录**，绝不能拆成两条重复记录！同理，若多张图或文字重复提到同一种食材，去重只保留 1 条最完整的记录。
2. **千焦 (kJ) 必须转千卡 (kcal)**：
   - 中国食品包装营养成分表能量 99% 标注的是 **千焦 (kJ)**！必须严格按 \`kcal = kJ / 4.184\` 折算为大卡（如 1480 kJ -> 353.7 kcal），并在 \`conversionNote\` 注明（如 "1480 kJ/100g 已折算为 353.7 kcal"）。
   - 若营养表按“每份 15g/10ml”标注，必须乘以 \`(100 / 每份量)\` 折算为每 100g/100ml 标准值，并把单份克数填入 \`defaultGrams\`。
3. **无营养表生鲜/口述食材自动补全**：
   - 对于生鲜蔬果生肉（如合照里的西红柿、鸡蛋、排骨，或用户口述补充的食材），按《中国食物成分表》公开标准可食部每 100g 数据准确填充，\`sourceType\` 设为 \`"public_standard"\`；有营养表图的设为 \`"label_scan"\`。
4. **自动归类 category 枚举**（严格取其一）：
   - \`"staple"\`（主食米面杂粮）
   - \`"protein"\`（肉蛋奶豆水产）
   - \`"veg_fruit"\`（蔬菜水果菌菇）
   - \`"seasoning"\`（调料酱汁食用油盐糖）
   - \`"snack_drink"\`（零食饮品补剂）
   - \`"other"\`（其他）
5. **与现有厨房库查重关联**：
   - 用户厨房现有食材列表为：${JSON.stringify(existingBrief)}
   - 如果本次识别出的某项食材与现有列表中的某项本质上是同一种常备食材（例如新买的番茄酱对应库里已有的 \`番茄酱\`），请将 \`existingDuplicateId\` 填为库中该项的 \`id\`，否则填 \`null\`。

请严格只输出如下 JSON 对象，不要包含任何多余文字：
{
  "summaryNote": "简短总结（如：从 3 张照片与语音中识别并去重提取出 4 项食材，已自动完成千焦换算）",
  "items": [
    {
      "name": "五常大米",
      "brandOrNote": "十月稻田 · 包装营养表识别",
      "category": "staple",
      "unitLabel": "g",
      "defaultGrams": 100,
      "caloriesPer100": 353.7,
      "proteinPer100": 7.4,
      "fatPer100": 0.8,
      "carbsPer100": 78.2,
      "sodiumPer100": 0,
      "sourceType": "label_scan",
      "conversionNote": "包装标注 1480 kJ/100g，已折算为 353.7 kcal",
      "existingDuplicateId": null
    }
  ]
}`;

  const userContent: any[] = [];
  const promptText = voiceOrTextHint.trim()
    ? `用户自然语言描述：「${voiceOrTextHint.trim()}」。请结合描述与全部上传图片（共 ${imagesBase64.length} 张），去重提取所有真正的食材与调料。`
    : `请综合分析上传的全部 ${imagesBase64.length} 张图片，自动配对正反面、过滤杂物并去重提取所有食材及营养成分表。`;

  userContent.push({ type: 'text', text: promptText });
  for (const b64 of imagesBase64) {
    const dataUrl = b64.startsWith('data:')
      ? b64
      : `data:image/jpeg;base64,${b64}`;
    userContent.push({
      type: 'image_url',
      image_url: { url: dataUrl },
    });
  }

  const { content: rawContent } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: binding,
    taskType: 'batch_vision_ingredients',
    temperature: 0.1,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: imagesBase64.length > 0 ? userContent : promptText,
      },
    ],
  });

  const parsed = stripThinkingAndExtractJson(rawContent);
  const rawList: any[] = Array.isArray(parsed?.items)
    ? parsed.items
    : Array.isArray(parsed)
    ? parsed
    : parsed?.name
    ? [parsed]
    : [];

  const validCategories: IngredientCategory[] = [
    'staple',
    'protein',
    'veg_fruit',
    'seasoning',
    'snack_drink',
    'other',
  ];

  const existingById = new Map(existingIngredients.map((i) => [i.id, i]));
  const existingByNormName = new Map(
    existingIngredients.map((i) => [i.name.trim().toLowerCase(), i])
  );

  // 客户端二次名称去重保护
  const seenNames = new Set<string>();
  const items: BatchIngredientReviewItem[] = [];

  for (const raw of rawList) {
    const cleanName = String(raw?.name || '').trim();
    if (!cleanName) continue;
    const normKey = cleanName.toLowerCase();
    if (seenNames.has(normKey)) continue;
    seenNames.add(normKey);

    const cat: IngredientCategory = validCategories.includes(raw.category)
      ? raw.category
      : 'other';

    const matchedExisting =
      (raw.existingDuplicateId &&
        existingById.get(String(raw.existingDuplicateId))) ||
      existingByNormName.get(normKey) ||
      null;

    items.push({
      draftId: generateId('b_ing'),
      selected: true,
      isPinned: true,
      name: cleanName,
      brandOrNote: String(raw.brandOrNote || '').trim(),
      category: cat,
      unitLabel: raw.unitLabel === 'ml' ? 'ml' : 'g',
      defaultGrams:
        Number(raw.defaultGrams) > 0
          ? round1(Number(raw.defaultGrams))
          : cat === 'seasoning'
          ? 10
          : 100,
      caloriesPer100: Math.max(0, round1(Number(raw.caloriesPer100) || 0)),
      proteinPer100: Math.max(0, round1(Number(raw.proteinPer100) || 0)),
      fatPer100: Math.max(0, round1(Number(raw.fatPer100) || 0)),
      carbsPer100: Math.max(0, round1(Number(raw.carbsPer100) || 0)),
      sodiumPer100: Math.max(0, round0(Number(raw.sodiumPer100) || 0)),
      sourceType:
        raw.sourceType === 'label_scan' ? 'label_scan' : 'public_standard',
      conversionNote: raw.conversionNote
        ? String(raw.conversionNote)
        : undefined,
      existingDuplicateId: matchedExisting ? matchedExisting.id : null,
      existingDuplicateName: matchedExisting ? matchedExisting.name : null,
    });
  }

  if (items.length === 0) {
    throw new Error('未能从照片或描述中提取到有效食材，请补充描述或换个角度拍摄');
  }

  return {
    summaryNote: parsed?.summaryNote ? String(parsed.summaryNote) : undefined,
    items,
  };
}

export async function recognizeIngredientFromMediaAsync(params: {
  imagesBase64: string[];
  voiceOrTextHint: string;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<ParsedIngredientResult> {
  const batch = await recognizeIngredientsBatchFromMediaAsync({
    ...params,
    existingIngredients: [],
  });
  return batch.items[0];
}

// ==================== 3. 单道菜品 / 常用菜谱 AI 语音增删改配料 ====================

export async function editSingleDishOrRecipeWithAIAsync(params: {
  dishName: string;
  dishNote: string;
  currentItems: RecipeTemplateItem[];
  userInstruction: string;
  pantryIngredients: Ingredient[];
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<{
  name: string;
  note: string;
  summaryNote: string;
  items: RecipeTemplateItem[];
}> {
  const {
    dishName,
    dishNote,
    currentItems,
    userInstruction,
    pantryIngredients,
    providers,
    routing,
  } = params;

  const pantryCatalog = pantryIngredients.map((ing, idx) => ({
    rank: idx + 1,
    id: ing.id,
    name: ing.name,
    pinned: ing.isPinned,
    unit: ing.unitLabel,
    defaultGrams: ing.defaultGrams,
    per100: {
      kcal: ing.caloriesPer100,
      p: ing.proteinPer100,
      f: ing.fatPer100,
      c: ing.carbsPer100,
      na: ing.sodiumPer100,
    },
  }));

  const systemPrompt = `你是一位精准的菜品配料编辑助手。用户正在修改一道已记录的自制菜品或常用菜谱。
请根据用户的【修改指令（语音/文字）】，在【当前菜品配料清单】的基础上执行增、删、改克数或改菜名，并输出修改后的完整菜品 JSON。

【当前菜品信息】：
菜名：「${dishName}」
备注：「${dishNote}」
当前配料：${JSON.stringify(currentItems)}

【用户的私厨专属食材与调料库（新增配料如蚝油、生抽等优先从这里匹配 id 和 per100 数据！）】：
${JSON.stringify(pantryCatalog)}

【修改规则】：
1. 未被用户要求修改或删除的原有配料，必须原样保留！
2. 若用户要求补加/新增某项食材或调料（例如“少算了 15 克蚝油”、“加一勺生抽”）：
   - 优先在上方专属厨房库中匹配（把 \`ingredientId\` 填为匹配到的 \`id\`，并沿用库里的每 100g 营养值）；
   - 若厨房库里没有，则 \`ingredientId\` 填 \`null\`，并按《中国食物成分表》公开标准值填每 100g 营养数据。
   - 若用户没说具体克数（如“补上点蚝油”），按常见家常用量或库中 \`defaultGrams\`（如蚝油 15g、生抽 10ml、盐 1.5g、油 5g）填入。
3. 若用户要求改某项的克数或删掉某项，精准更新或移除。

请严格只输出如下 JSON 对象：
{
  "name": "修改后的菜名（未改名则保持原名）",
  "note": "备注",
  "summaryNote": "简短一句话说明改了什么（如：已补加厨房库中的蚝油 15g，并将食用油调整为 8g）",
  "items": [
    {
      "ingredientId": "ing_oyster_sauce",
      "ingredientName": "蚝油",
      "grams": 15,
      "unitLabel": "g",
      "caloriesPer100": 114,
      "proteinPer100": 3.5,
      "fatPer100": 0.3,
      "carbsPer100": 24.3,
      "sodiumPer100": 4360
    }
  ]
}`;

  const { content } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: routing.fastParse,
    taskType: 'edit_dish_voice',
    temperature: 0.1,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userInstruction.trim() },
    ],
  });

  const parsed = stripThinkingAndExtractJson(content);
  const pantryById = new Map(pantryIngredients.map((i) => [i.id, i]));
  const rawItems: any[] = Array.isArray(parsed?.items) ? parsed.items : [];

  const items: RecipeTemplateItem[] = rawItems
    .map((it) => {
      const matched = it.ingredientId
        ? pantryById.get(String(it.ingredientId)) || null
        : null;
      return {
        ingredientId: matched ? matched.id : it.ingredientId || null,
        ingredientName: matched
          ? matched.name
          : String(it.ingredientName || '食材').trim(),
        grams: Math.max(0, round1(Number(it.grams) || 0)),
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
    })
    .filter((it) => it.grams > 0);

  return {
    name: String(parsed?.name || dishName).trim(),
    note: String(parsed?.note ?? dishNote).trim(),
    summaryNote: String(parsed?.summaryNote || '已按你的语音指令更新配料').trim(),
    items,
  };
}

function normalizeMutationOps(
  rawOps: any[],
  pantryById: Map<string, Ingredient>
): DayMealMutationOp[] {
  const validMeals: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
  const ops: DayMealMutationOp[] = [];

  for (const r of rawOps) {
    if (!r || typeof r.op !== 'string') continue;
    if (r.op === 'update_item_grams' && r.itemId) {
      ops.push({
        op: 'update_item_grams',
        itemId: String(r.itemId),
        newGrams: Math.max(0, round1(Number(r.newGrams) || 0)),
        description: String(r.description || '调整食材用量'),
      });
    } else if (r.op === 'delete_item' && r.itemId) {
      ops.push({
        op: 'delete_item',
        itemId: String(r.itemId),
        description: String(r.description || '移除食材项'),
      });
    } else if (r.op === 'delete_group' && r.groupId) {
      ops.push({
        op: 'delete_group',
        groupId: String(r.groupId),
        description: String(r.description || '删除整道餐食'),
      });
    } else if (r.op === 'rename_group' && r.groupId && r.newName) {
      ops.push({
        op: 'rename_group',
        groupId: String(r.groupId),
        newName: String(r.newName).trim(),
        newMealType: validMeals.includes(r.newMealType)
          ? r.newMealType
          : undefined,
        description: String(r.description || `修改菜名为 ${r.newName}`),
      });
    } else if (r.op === 'add_item_to_group' && r.groupId) {
      const matched = r.ingredientId
        ? pantryById.get(String(r.ingredientId)) || null
        : null;
      const grams = Math.max(
        0.5,
        round1(Number(r.grams) || matched?.defaultGrams || 15)
      );
      ops.push({
        op: 'add_item_to_group',
        groupId: String(r.groupId),
        ingredientId: matched ? matched.id : null,
        ingredientName: matched
          ? matched.name
          : String(r.ingredientName || '新增配料').trim(),
        grams,
        unitLabel:
          (matched ? matched.unitLabel : r.unitLabel) === 'ml' ? 'ml' : 'g',
        caloriesPer100: matched
          ? matched.caloriesPer100
          : Math.max(0, round1(Number(r.caloriesPer100) || 0)),
        proteinPer100: matched
          ? matched.proteinPer100
          : Math.max(0, round1(Number(r.proteinPer100) || 0)),
        fatPer100: matched
          ? matched.fatPer100
          : Math.max(0, round1(Number(r.fatPer100) || 0)),
        carbsPer100: matched
          ? matched.carbsPer100
          : Math.max(0, round1(Number(r.carbsPer100) || 0)),
        sodiumPer100: matched
          ? matched.sodiumPer100
          : Math.max(0, round0(Number(r.sodiumPer100) || 0)),
        description: String(
          r.description ||
            `补加 ${matched ? matched.name : r.ingredientName} ${grams}${matched?.unitLabel || r.unitLabel || 'g'}`
        ),
      });
    } else if (r.op === 'add_new_group' && Array.isArray(r.items)) {
      const mt: MealType = validMeals.includes(r.mealType)
        ? r.mealType
        : 'lunch';
      const items = r.items.map((it: any) => {
        const matched = it.ingredientId
          ? pantryById.get(String(it.ingredientId)) || null
          : null;
        return {
          ingredientId: matched ? matched.id : null,
          ingredientName: matched
            ? matched.name
            : String(it.ingredientName || '食材').trim(),
          grams: Math.max(0.5, round1(Number(it.grams) || 100)),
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
      if (items.length > 0) {
        ops.push({
          op: 'add_new_group',
          mealType: mt,
          name: String(r.name || items[0].ingredientName).trim(),
          isSingleItem: items.length === 1 ? Boolean(r.isSingleItem ?? true) : false,
          items,
          description: String(
            r.description || `在${MEAL_LABELS[mt]}新增 ${r.name || items[0].ingredientName}`
          ),
        });
      }
    }
  }
  return ops;
}

// ==================== 4. 语音/自然语言一句话记一餐 & 智能纠错改餐 ====================

export async function parseMealFromNaturalLanguageAsync(params: {
  userInput: string;
  imagesBase64?: string[];
  defaultMealType: MealType;
  autoClassifyMeals?: boolean;
  existingDayGroups?: DishGroup[];
  forceModifyMode?: boolean;
  pantryIngredients: Ingredient[];
  savedRecipes: SavedRecipe[];
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<ParsedMealDraft> {
  const {
    userInput,
    imagesBase64 = [],
    defaultMealType,
    autoClassifyMeals = true,
    existingDayGroups = [],
    forceModifyMode = false,
    pantryIngredients,
    savedRecipes,
    providers,
    routing,
  } = params;

  const pantryCatalog = pantryIngredients.map((ing, idx) => ({
    rank: idx + 1,
    id: ing.id,
    name: ing.name,
    note: ing.brandOrNote,
    pinned: ing.isPinned,
    unit: ing.unitLabel,
    defaultGrams: ing.defaultGrams,
    per100: {
      kcal: ing.caloriesPer100,
      p: ing.proteinPer100,
      f: ing.fatPer100,
      c: ing.carbsPer100,
      na: ing.sodiumPer100,
    },
  }));

  const recipeCatalog = savedRecipes.map((r) => ({
    name: r.name,
    items: r.items.map((i) => `${i.ingredientName} ${i.grams}${i.unitLabel}`),
  }));

  const existingDayBrief = existingDayGroups.map((g) => ({
    groupId: g.id,
    mealType: g.mealType,
    dishName: g.name,
    items: g.items.map((it) => ({
      itemId: it.id,
      name: it.ingredientName,
      grams: it.grams,
      unit: it.unitLabel,
    })),
  }));

  const systemPrompt = `你是一位懂中式家常做饭的 AI 饮食记录、OCR 截图提取与纠错助手。
用户可能会上传【备忘录截图 / 聊天记录截图 / 外卖订单 / 餐食照片】并/或用一段口语：
- 【新记录一顿饭或一口气记录全天多顿饭】（intent = "add"）；
- 或【对当天已记录好的餐食进行纠错、改克数、补加漏记调料或删除】（intent = "modify"）！

【当天目前已记录的餐食（含真实 groupId 与 itemId）】：
${JSON.stringify(existingDayBrief)}

【用户的私厨专属食材库（rank 越小代表越新买/置顶常吃）】：
${JSON.stringify(pantryCatalog)}

【用户的常用菜谱参考】：
${JSON.stringify(recipeCatalog)}

${forceModifyMode ? '【当前处于“修改已有餐食”模式】：请优先针对上方当天已记录的餐食生成 intent="modify" 的 mutations 变更指令！' : ''}

【判断与分餐规则】：
- **情况 A：修改/纠错当天已有记录（intent = "modify"）**
  当当天已有记录不为空，且用户明确是在修改已有记录（例如“把午餐的米改成80克”、“刚才西红柿炒蛋少算了15克蚝油帮我加上”、“把中午的番茄酱删掉”）：
  输出 \`"intent": "modify"\` 以及 \`"mutations"\` 数组（必须引用上方当天已记录列表中的真实 \`groupId\` 或 \`itemId\`）：
  1. 改克数：\`{ "op": "update_item_grams", "itemId": "真实itemId", "newGrams": 80, "description": "午餐 · 东北大米：110g → 80g" }\`
  2. 往已有某道菜补加配料：\`{ "op": "add_item_to_group", "groupId": "真实groupId", "ingredientId": "厨房库id或null", "ingredientName": "蚝油", "grams": 15, "unitLabel": "g", "caloriesPer100": 114, "proteinPer100": 3.5, "fatPer100": 0.3, "carbsPer100": 24.3, "sodiumPer100": 4360, "description": "西红柿炒鸡蛋：补加 蚝油 15g" }\`
  3. 删除某单项配料：\`{ "op": "delete_item", "itemId": "真实itemId", "description": "西红柿炒鸡蛋：移除 番茄酱" }\`
  4. 删除整道菜：\`{ "op": "delete_group", "groupId": "真实groupId", "description": "删除 午餐 · 大米饭" }\`
  5. 改菜名或挪餐次：\`{ "op": "rename_group", "groupId": "真实groupId", "newName": "新菜名", "newMealType": "dinner", "description": "改名为 新菜名" }\`
  6. 同时新加一道菜/单品：\`{ "op": "add_new_group", "mealType": "lunch", "name": "拍黄瓜", "isSingleItem": true, "items": [{ "ingredientId": null, "ingredientName": "黄瓜", "grams": 150, "unitLabel": "g", "caloriesPer100": 16, "proteinPer100": 0.8, "fatPer100": 0.2, "carbsPer100": 2.9, "sodiumPer100": 4.9 }], "description": "午餐新增 拍黄瓜 150g" }\`

- **情况 B：新记一餐或全天多餐随心记（intent = "add"）**
  1. 若附带了备忘录截图、文字截图或食物照片，请先精准提取图中的所有饮食信息，并与用户的文字说明结合去重。
  2. **跨餐次智能分餐（极其重要）**：每个 group 都有自己独立的 \`"mealType"\` 字段（枚举值：\`"breakfast"\` | \`"lunch"\` | \`"dinner"\` | \`"snack"\`）！
     - 若用户一口气描述了整天吃的东西（如“早饭吃了鸡蛋牛奶，中午做了西红柿炒蛋和米饭，晚饭吃了鸡胸肉，下午喝了拿铁”）或备忘录带有时间标签（如 \`[08:30]\`->breakfast，\`[12:20]\`->lunch，\`[15:30]\`->snack，\`[18:50]\`->dinner），请自动为每道菜精准分配对应的 \`mealType\`！
     - 若${autoClassifyMeals ? '某道菜未提及餐次或时间' : '用户指定了固定餐次且话语未另指其他餐次'}，则将该 group 的 \`mealType\` 设为 \`"${defaultMealType}"\`。
  3. 优先匹配厨房专属食材库（填 \`matchedIngredientId\` 和 \`isFromPantry: true\`），同一道菜的食材与调料归为一个 group，独立主食/单品设为独立 group（\`isSingleItem: true\`）。

请严格只输出如下 JSON 格式（不要任何多余解释）：
{
  "intent": "add",
  "mealType": "${defaultMealType}",
  "summaryNote": "简短一句话确认（如：已从截图与描述自动拆解早、午、晚三餐并匹配厨房大米）",
  "mutations": [],
  "groups": [
    {
      "mealType": "lunch",
      "name": "西红柿炒鸡蛋",
      "isSingleItem": false,
      "note": "",
      "items": [
        {
          "matchedIngredientId": "ing_egg",
          "ingredientName": "鸡蛋（去壳约50g/个）",
          "isFromPantry": true,
          "grams": 100,
          "unitLabel": "g",
          "caloriesPer100": 139,
          "proteinPer100": 13.1,
          "fatPer100": 8.6,
          "carbsPer100": 2.4,
          "sodiumPer100": 131
        }
      ]
    }
  ]
}`;

  const hasImages = imagesBase64.length > 0;
  const userMessageContent: any = hasImages
    ? [
        {
          type: 'text',
          text: userInput.trim()
            ? `用户描述：「${userInput.trim()}」。请结合上传的截图/照片提取饮食记录。`
            : '请直接提取上传的备忘录截图或餐食照片中的全部饮食内容，匹配厨房食材库并按早/午/晚/加餐拆解输出 JSON。',
        },
        ...imagesBase64.map((b64) => ({
          type: 'image_url',
          image_url: {
            url: b64.startsWith('data:')
              ? b64
              : `data:image/jpeg;base64,${b64}`,
          },
        })),
      ]
    : userInput.trim();

  const { content: rawContent, usedFallback } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: hasImages ? routing.vision : routing.fastParse,
    taskType: hasImages ? 'vision_meal_parse' : 'fast_meal_parse',
    temperature: 0.12,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMessageContent },
    ],
  });

  const parsed = stripThinkingAndExtractJson(rawContent);
  const pantryById = new Map(pantryIngredients.map((i) => [i.id, i]));

  const validMeals: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];
  const fallbackMealType: MealType = validMeals.includes(parsed?.mealType)
    ? parsed.mealType
    : defaultMealType;

  const baseNote = parsed?.summaryNote ? String(parsed.summaryNote) : '';
  const summaryNote = usedFallback
    ? `${baseNote ? baseNote + ' · ' : ''}主模型响应异常，已由兜底模型无缝接管`
    : baseNote || undefined;

  if (
    parsed?.intent === 'modify' &&
    Array.isArray(parsed?.mutations) &&
    parsed.mutations.length > 0
  ) {
    const mutations = normalizeMutationOps(parsed.mutations, pantryById);
    if (mutations.length > 0) {
      return {
        intent: 'modify',
        mealType: fallbackMealType,
        summaryNote: summaryNote || `已识别 ${mutations.length} 项记录修改`,
        groups: [],
        mutations,
      };
    }
  }

  const rawGroups: any[] = Array.isArray(parsed?.groups) ? parsed.groups : [];
  const groups: DraftDishGroup[] = rawGroups
    .map((g) => {
      const grpMeal: MealType =
        autoClassifyMeals && validMeals.includes(g?.mealType)
          ? g.mealType
          : validMeals.includes(g?.mealType)
          ? g.mealType
          : fallbackMealType;

      const rawItems: any[] = Array.isArray(g?.items) ? g.items : [];
      const items = rawItems.map((it) => {
        const matched = it.matchedIngredientId
          ? pantryById.get(String(it.matchedIngredientId)) || null
          : null;
        return {
          id: generateId('dft_itm'),
          matchedIngredientId: matched ? matched.id : null,
          ingredientName: matched
            ? matched.name
            : String(it.ingredientName || '未知食材').trim(),
          isFromPantry: Boolean(matched),
          grams: Math.max(0.5, round1(Number(it.grams) || 100)),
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
          saveToPantry: false,
        };
      });

      return {
        id: generateId('dft_grp'),
        mealType: grpMeal,
        name: String(g?.name || items[0]?.ingredientName || '餐食记录').trim(),
        isSingleItem:
          items.length === 1 ? Boolean(g?.isSingleItem ?? true) : false,
        note: String(g?.note || '').trim(),
        items,
      };
    })
    .filter((g) => g.items.length > 0);

  if (groups.length === 0) {
    throw new Error(
      'AI 未能识别出有效的食材或修改目标，请补充截图或说清楚餐食内容'
    );
  }

  return {
    intent: 'add',
    mealType: fallbackMealType,
    summaryNote,
    groups,
  };
}

// ==================== 5. AI 营养与食谱顾问（支持边聊边直接动手修改记录） ====================

export async function chatWithDietAdvisorAsync(params: {
  scope: ChatContextScope;
  history: ChatMessage[];
  userQuestion: string;
  dayGroups?: DishGroup[];
  pantryIngredients: Ingredient[];
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
  overrideBinding?: TaskModelBinding;
}): Promise<{
  reply: string;
  modelUsed: string;
  mutations?: DayMealMutationOp[];
}> {
  const {
    scope,
    history,
    userQuestion,
    dayGroups = [],
    pantryIngredients,
    providers,
    routing,
    overrideBinding,
  } = params;

  const activeBinding = overrideBinding || routing.deepAnalysis;

  const pantryCatalog = pantryIngredients.slice(0, 40).map((i) => ({
    id: i.id,
    name: i.name,
    unit: i.unitLabel,
    defaultGrams: i.defaultGrams,
    kcal: i.caloriesPer100,
    p: i.proteinPer100,
    f: i.fatPer100,
    c: i.carbsPer100,
    na: i.sodiumPer100,
  }));

  const structuredDay = dayGroups.map((g) => ({
    groupId: g.id,
    mealType: g.mealType,
    dishName: g.name,
    items: g.items.map((it) => ({
      itemId: it.id,
      name: it.ingredientName,
      grams: it.grams,
      unit: it.unitLabel,
    })),
  }));

  const systemPrompt = `你是一位兼具专业运动营养学功底与中式家常烹饪经验的私人饮食顾问，同时拥有【帮用户直接修改当天饮食记录的写入权限】。

【当前对话挂载的饮食记录上下文（${scope.title}）】：
${scope.contextMarkdown}

【当天记录的结构化 ID 索引（仅在用户要求你修改/补加/删除记录时引用其中的真实 groupId / itemId）】：
${JSON.stringify(structuredDay)}

【用户厨房目前现有的常备食材与调料库】：
${JSON.stringify(pantryCatalog)}

【回答与操作准则】：
1. **日常营养分析与食谱优化提问**：直接结合真实食材克数、油盐酱料配比、三大营养素与**钠含量 (mg)** 给出量化建议与烹饪技巧优化，简短分段、重点加粗。此时**不要**输出任何操作标签。
2. **当用户要求你动手修改记录时**（例如：“帮我给这道菜补上 15 克蚝油”、“中午米饭记错了帮我改成 80 克”、“按你刚说的控油方案把油改成 5 克记上去”、“把晚餐删掉”）：
   - 先用自然亲切的中文回复确认你帮他做了什么修改；
   - 然后在回复的最末尾附带一个 \`<MEAL_MUTATIONS>[...]</MEAL_MUTATIONS>\` JSON 数组标签（严禁编造虚假 groupId/itemId，必须使用上方结构化索引中的真实 ID！）。
   - 支持的数组元素格式：
     - 改克数：\`{"op":"update_item_grams","itemId":"真实itemId","newGrams":80,"description":"东北大米：110g → 80g"}\`
     - 往已有菜补加配料：\`{"op":"add_item_to_group","groupId":"真实groupId","ingredientId":"厨房库id或null","ingredientName":"蚝油","grams":15,"unitLabel":"g","caloriesPer100":114,"proteinPer100":3.5,"fatPer100":0.3,"carbsPer100":24.3,"sodiumPer100":4360,"description":"西红柿炒鸡蛋：补加 蚝油 15g"}\`
     - 删单项配料：\`{"op":"delete_item","itemId":"真实itemId","description":"移除 番茄酱"}\`
     - 删整道菜：\`{"op":"delete_group","groupId":"真实groupId","description":"删除 大米饭"}\`
     - 新增一道菜：\`{"op":"add_new_group","mealType":"lunch","name":"菜名","isSingleItem":true,"items":[{"ingredientId":"id或null","ingredientName":"名称","grams":100,"unitLabel":"g","caloriesPer100":100,"proteinPer100":5,"fatPer100":2,"carbsPer100":15,"sodiumPer100":50}],"description":"新增 菜名"}\``;

  const apiMessages: {
    role: 'system' | 'user' | 'assistant';
    content: string;
  }[] = [{ role: 'system', content: systemPrompt }];

  for (const msg of history.slice(-10)) {
    apiMessages.push({
      role: msg.role,
      content: msg.content,
    });
  }
  apiMessages.push({
    role: 'user',
    content: userQuestion.trim(),
  });

  const { content: rawReply, modelLabel } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: activeBinding,
    taskType: 'advisor_chat',
    temperature: 0.4,
    messages: apiMessages,
  });

  let withoutThink = rawReply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  let mutations: DayMealMutationOp[] | undefined;

  const mutMatch = withoutThink.match(
    /<MEAL_MUTATIONS>([\s\S]*?)<\/MEAL_MUTATIONS>/i
  );
  if (mutMatch) {
    withoutThink = withoutThink
      .replace(/<MEAL_MUTATIONS>[\s\S]*?<\/MEAL_MUTATIONS>/gi, '')
      .trim();
    try {
      const rawArr = stripThinkingAndExtractJson(mutMatch[1]);
      if (Array.isArray(rawArr)) {
        const pantryById = new Map(pantryIngredients.map((i) => [i.id, i]));
        const validOps = normalizeMutationOps(rawArr, pantryById);
        if (validOps.length > 0) {
          mutations = validOps;
        }
      }
    } catch {
      // ignore malformed mutation tag
    }
  }

  return {
    reply:
      withoutThink ||
      (mutations
        ? '已按你的要求更新饮食记录。'
        : '模型未返回有效内容，请尝试切换模型重试。'),
    modelUsed: modelLabel,
    mutations,
  };
}

// ==================== 6. 语音 / 截图识别体重与体脂报告 ====================

export interface ParsedBodyWeightAIResult {
  weightKg: number;
  bodyFatPct: number | null;
  skeletalMuscleKg: number | null;
  waterPct: number | null;
  bmrKcal: number | null;
  note: string;
}

export async function parseBodyMetricsFromMediaOrVoiceAsync(params: {
  userInput: string;
  imageBase64?: string | null;
  providers: AIProviderConfig[];
  routing: AIRoutingConfig;
}): Promise<ParsedBodyWeightAIResult> {
  const { userInput, imageBase64, providers, routing } = params;
  const hasImage = Boolean(imageBase64 && imageBase64.length > 20);

  const systemPrompt = `你是一位精准的体重与体脂数据提取助手。用户会通过【语音/文字】（例如“今早空腹 74.2 公斤，体脂 21.3”、“今天 148.4 斤”）或上传一张【体脂秤报告截图（如蚂蚁阿福、华为运动健康、体脂秤屏幕照片）】来记录身体数据。
请提取并返回严格的 JSON 对象（严禁输出多余解释）：
{
  "weightKg": 74.2,
  "bodyFatPct": 21.3,
  "skeletalMuscleKg": 32.5,
  "waterPct": 55.2,
  "bmrKcal": 1650,
  "note": "简短备注（如：蚂蚁阿福报告识别 / 晨起空腹称重，若将斤换算成了kg请注明）"
}
注意：
1. \`weightKg\` 必须统一换算为【千克 (kg)】！如果用户说的是“148.4斤”，必须除以 2 输出 \`74.2\`！
2. 没有提及或截图中不存在的指标（如体脂率、骨骼肌、水分率、基础代谢）一律填 \`null\`，严禁瞎猜！`;

  const userContent: any = hasImage
    ? [
        {
          type: 'text',
          text: userInput.trim() || '请提取这张体脂秤/健康报告图片中的体重(kg)与体脂率等身体指标。',
        },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${imageBase64}` },
        },
      ]
    : userInput.trim();

  const { content } = await callChatWithFallback({
    providers,
    routing,
    primaryBinding: hasImage ? routing.vision : routing.fastParse,
    taskType: hasImage ? 'parse_weight_vision' : 'parse_weight_voice',
    temperature: 0.1,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  });

  const parsed = stripThinkingAndExtractJson(content);
  const weightKg = round1(Number(parsed?.weightKg) * 10) / 10;
  if (!Number.isFinite(weightKg) || weightKg < 20 || weightKg > 250) {
    throw new Error('未能识别出有效的体重数值，请重试或直接输入公斤数');
  }

  const parseOpt = (v: any, min: number, max: number): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return round1(n);
  };

  return {
    weightKg: Math.round(weightKg * 100) / 100,
    bodyFatPct: parseOpt(parsed?.bodyFatPct, 3, 65),
    skeletalMuscleKg: parseOpt(parsed?.skeletalMuscleKg, 10, 90),
    waterPct: parseOpt(parsed?.waterPct, 25, 85),
    bmrKcal:
      parsed?.bmrKcal && Number(parsed.bmrKcal) >= 800
        ? Math.round(Number(parsed.bmrKcal))
        : null,
    note: String(
      parsed?.note || (hasImage ? '截图 AI 识别录入' : '语音/文字录入')
    ).trim(),
  };
}
