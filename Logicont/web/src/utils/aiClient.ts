import type {
  AiChatMessage,
  AiEffectContext,
  AiProvider,
  AiSettings,
  AiTentativePreset,
  EqBand,
  EqFilterType,
  FxModuleState,
  PipelineSlotState,
} from '../types/dsp';
import { FX_CATALOG, createFxModuleFromType, getFxDefinition } from '../data/fxCatalog';
import { hostHttpPostJson, type HostHttpPostResponse } from '../bridge/hostBridge';
import { migrateParams } from './fxValues';

export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  gemini: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-20250514',
};

export const AI_MODEL_SUGGESTIONS: Record<AiProvider, string[]> = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
  anthropic: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-20241022'],
};

const HIDDEN_FX_TYPES = new Set<string>([
  'JustIntonation',
  'ModeSwap',
  'Swing',
  'BassManagement',
  'ChannelDivider',
  'FIRCrossover',
  'MultiChannelPanel',
  'SpatialMapper',
  'SoundFontPlayer',
  'RoomEQ',
  'HeadphoneEQ',
  'FiveBandFIRPEQ',
  'GroupDelayEQ',
  'GroupDelayPEQ',
  'AnalogMeter',
  'ChromaSpiral',
  'LevelMeter',
  'NoteSpectrogram',
  'PitchMeter',
  'RhythmAnalyzer',
  'Spectrogram',
  'StereoMeter',
]);

const VALID_EQ_TYPES = new Set<EqFilterType>(['PK', 'LS', 'HS', 'LP', 'HP', 'BP', 'NO', 'AP']);

const PRESET_START_TAG = '<<<LOGICONT_PRESET>>>';
const PRESET_END_TAG = '<<<END_LOGICONT_PRESET>>>';

function buildCatalogSummary(): string {
  const lines: string[] = [];
  for (const def of FX_CATALOG) {
    if (HIDDEN_FX_TYPES.has(def.type)) continue;
    const paramList = def.params
      .map((p) => {
        if (p.options && p.options.length > 0 && p.options.length <= 12) {
          const opts = p.options.map((o, i) => `${i}:${o}`).join('|');
          return `${p.key}{${opts}}`;
        }
        return `${p.key}[${p.min}..${p.max}${p.unit ? p.unit : ''}]`;
      })
      .join(', ');
    lines.push(`- ${def.type} (${def.category}): ${paramList || 'no numeric params'}`);
  }
  return lines.join('\n');
}

function buildCurrentStateSummary(slot: PipelineSlotState): string {
  const eqSummary = slot.bandsL
    .filter((b) => b.enabled !== false)
    .slice(0, 16)
    .map(
      (b) =>
        `${b.type ?? 'PK'} ${Math.round(b.freqHz)}Hz ${b.gainDb >= 0 ? '+' : ''}${b.gainDb.toFixed(1)}dB Q${b.q.toFixed(2)}`
    )
    .join('; ');
  const fxSummary = slot.modules
    .slice(0, 16)
    .map((m) => `${m.enabled === false ? '[OFF] ' : ''}${m.type}`)
    .join(' -> ');
  return [
    `PRE-GAIN: ${slot.preGainDb.toFixed(1)} dB`,
    `EQ (${slot.eqPhaseMode}): ${eqSummary || 'Flat / none'}`,
    `FX Pipeline: ${fxSummary || 'Empty'}`,
  ].join('\n');
}

export function buildEffectContextFromType(type: string, isEn: boolean): AiEffectContext | null {
  const def = getFxDefinition(type);
  if (!def) return null;
  const paramsSummary = def.params
    .map((p) => `${p.label} (${p.key}: ${p.min}..${p.max}${p.unit ? ` ${p.unit}` : ''})`)
    .join(', ');
  return {
    type: def.type,
    category: def.category,
    description: isEn ? def.description : def.descriptionJa ?? def.description,
    paramsSummary,
  };
}

function buildSystemPrompt(
  language: 'ja' | 'en',
  shareState: boolean,
  slot: PipelineSlotState | null,
  focusedEffect: AiEffectContext | null
): string {
  const langRule =
    language === 'en'
      ? 'Always respond in clear, concise English.'
      : '常に自然で分かりやすい日本語で回答してください。';

  const parts: string[] = [
    'You are a senior mastering & psychoacoustic DSP engineer advising inside the Logicont Android audio app.',
    langRule,
    'NEVER output raw JSON, code blocks, or JSON syntax in your visible explanation text.',
    'Explain your reasoning in plain, user-friendly language grounded in human hearing and psychoacoustics.',
    'CRITICAL RULE — DO NOT MODIFY THE MAIN EQ TAB: NEVER output "preGainDb" or "bandsL". Whenever tonal or frequency shaping is needed, add EQ effects inside the FX pipeline (e.g., FifteenBandPEQ, FifteenBandGEQ, FiveBandPEQ, FiveBandDynamicEQ, TiltEQ, TonalBalanceEQ, LoudnessEqualizer, HiPassFilter, LoPassFilter).',
    'PSYCHOACOUSTIC & SOUND-ENGINEERING PRINCIPLES (MUST FOLLOW):',
    '- Account for human equal-loudness perception (ISO 226 / Fletcher-Munson): low bass and extreme treble lose perceived level at quiet listening volumes; harsh sensitivity peaks around 2.5-4.5 kHz; sibilance sits around 5.5-8.5 kHz; boxiness/mud builds up around 200-400 Hz.',
    '- Prefer subtractive cleanup before boosting: gently cut masking mud/harshness with narrower Q (1.8-4.0), and apply wide musical boosts (Q 0.6-1.4) sparingly (+1 to +4 dB max for natural tone).',
    '- Avoid simplistic 1-2 band tweaks! When using FifteenBandPEQ, FiveBandPEQ, or FifteenBandGEQ, shape a cohesive, natural multi-band curve (4 to 8+ well-chosen active bands across sub/low/low-mid/mid/presence/air) with realistic Q and gain relationships.',
    '- Order effects in a proper mastering signal chain: (1) cleanup / sub-HPF / tonal EQ -> (2) dynamics / compression / dynamic EQ -> (3) subtle harmonics / saturation / tube -> (4) spatial / crossfeed / reverb -> (5) safety volume / gain / limiter.',
    '- Preserve headroom: keep overall perceived loudness balanced and avoid clipping when stacking modules.',
    '- When using FX modules with enable/bypass flags per band (e.g., eqBand1Enabled or similar exact keys), explicitly set those flags to enabled (1) for every active band you configure.',
    'Only recommend effects and parameter keys that exist verbatim in the Available Effects list below.',
    'When recommending an effect chain the user can audition, append ONE hidden structured block at the very end using EXACT delimiters:',
    PRESET_START_TAG,
    'STRICT JSON PARAM FORMAT: Inside "params", ALWAYS use flat exact keys copied verbatim from Available Effects — including bracketed index keys like "frequencies[0]": 60, "gains[0]": -2.0, "qValues[0]": 2.2. NEVER use nested arrays. All values MUST be numbers (for {0:OptA|1:OptB} options, output the integer index like 0 or 1; for boolean flags, output 1 or 0). Omit modules you do not actually modify from default.',
    '{"name":"Short preset name","summary":"1-2 sentence plain-language summary of the acoustic design and key changes","modules":[{"type":"ExactEffectType","enabled":true,"params":{"exactParamKey":1.0}}]}',
    PRESET_END_TAG,
    'If the user is only asking a conceptual question without requesting a preset change, you may omit the hidden block.',
    'Available Effects:\n' + buildCatalogSummary(),
  ];

  if (shareState && slot) {
    parts.push('Current User Pipeline State:\n' + buildCurrentStateSummary(slot));
  }

  if (focusedEffect) {
    parts.push(
      `Focused Effect Context:\nType: ${focusedEffect.type} (${focusedEffect.category})\nDescription: ${focusedEffect.description}\nParameters: ${focusedEffect.paramsSummary}`
    );
  }

  return parts.join('\n\n');
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function validateAndBuildPreset(rawObj: unknown): AiTentativePreset | null {
  if (!rawObj || typeof rawObj !== 'object') return null;
  const obj = rawObj as Record<string, unknown>;

  const rawModules = Array.isArray(obj.modules) ? obj.modules : [];
  const validatedModules: FxModuleState[] = [];

  for (const item of rawModules) {
    if (!item || typeof item !== 'object') continue;
    const modRec = item as Record<string, unknown>;
    const type = typeof modRec.type === 'string' ? modRec.type.trim() : '';
    if (!type || HIDDEN_FX_TYPES.has(type)) continue;
    const def = getFxDefinition(type);
    if (!def) continue;

    const base = createFxModuleFromType(def.type);
    base.enabled = modRec.enabled !== false;
    base.expanded = false;
    base.locked = false;

    const rawParamsInput =
      modRec.params && typeof modRec.params === 'object' && !Array.isArray(modRec.params)
        ? (modRec.params as Record<string, unknown>)
        : {};

    // Flatten accidental array params (e.g. "frequencies": [60, 250] -> "frequencies[0]": 60, "frequencies[1]": 250)
    const flatParams: Record<string, unknown> = {};
    const flatLowerMap = new Map<string, unknown>();
    for (const [rawKey, rawVal] of Object.entries(rawParamsInput)) {
      const k = rawKey.trim();
      if (Array.isArray(rawVal)) {
        rawVal.forEach((entry, idx) => {
          const bKey = `${k}[${idx}]`;
          flatParams[bKey] = entry;
          flatLowerMap.set(bKey.toLowerCase(), entry);
        });
      } else {
        flatParams[k] = rawVal;
        flatLowerMap.set(k.toLowerCase(), rawVal);
      }
    }

    const coerceParamValue = (val: unknown, spec: (typeof def.params)[number]): number | null => {
      if (typeof val === 'boolean') return clamp(val ? 1 : 0, spec.min, spec.max);
      if (typeof val === 'number') return Number.isFinite(val) ? clamp(val, spec.min, spec.max) : null;
      if (typeof val === 'string') {
        const s = val.trim();
        if (!s) return null;
        const asNum = Number(s);
        if (Number.isFinite(asNum)) return clamp(asNum, spec.min, spec.max);
        const lower = s.toLowerCase();
        if (spec.options && spec.options.length > 0) {
          const exactIdx = spec.options.findIndex((o) => o.toLowerCase() === lower);
          if (exactIdx >= 0) return clamp(exactIdx, spec.min, spec.max);
          const partialIdx = spec.options.findIndex(
            (o) => o.toLowerCase().includes(lower) || lower.includes(o.toLowerCase())
          );
          if (partialIdx >= 0) return clamp(partialIdx, spec.min, spec.max);
        }
        if (lower === 'true' || lower === 'on' || lower === 'yes' || lower === 'enabled') {
          return clamp(1, spec.min, spec.max);
        }
        if (lower === 'false' || lower === 'off' || lower === 'no' || lower === 'disabled') {
          return clamp(0, spec.min, spec.max);
        }
      }
      return null;
    };

    for (const spec of def.params) {
      let rawVal: unknown = undefined;
      if (Object.prototype.hasOwnProperty.call(flatParams, spec.key)) {
        rawVal = flatParams[spec.key];
      } else if (flatLowerMap.has(spec.key.toLowerCase())) {
        rawVal = flatLowerMap.get(spec.key.toLowerCase());
      }
      if (rawVal === undefined) continue;
      const coerced = coerceParamValue(rawVal, spec);
      if (coerced !== null) {
        base.params[spec.key] = coerced;
      }
    }

    // Apply standard Logicont param migration so keys match DSP exactly
    base.params = migrateParams(def.type, base.params);

    if (
      modRec.stringParams &&
      typeof modRec.stringParams === 'object' &&
      !Array.isArray(modRec.stringParams)
    ) {
      const sp: Record<string, string> = {};
      for (const [k, v] of Object.entries(modRec.stringParams as Record<string, unknown>)) {
        if (typeof v === 'string') sp[k] = v;
      }
      if (Object.keys(sp).length > 0) base.stringParams = sp;
    }

    validatedModules.push(base);
  }

  let validatedBands: EqBand[] | undefined;
  if (Array.isArray(obj.bandsL) && obj.bandsL.length > 0) {
    const bands: EqBand[] = [];
    obj.bandsL.slice(0, 20).forEach((b, idx) => {
      if (!b || typeof b !== 'object') return;
      const br = b as Record<string, unknown>;
      const rawType = typeof br.type === 'string' ? br.type.toUpperCase() : 'PK';
      const eqType: EqFilterType = VALID_EQ_TYPES.has(rawType as EqFilterType)
        ? (rawType as EqFilterType)
        : 'PK';
      const freq = Number(br.freqHz);
      const gain = Number(br.gainDb);
      const q = Number(br.q);
      if (!Number.isFinite(freq)) return;
      bands.push({
        id: `ai_b_${idx + 1}`,
        type: eqType,
        enabled: br.enabled !== false,
        freqHz: clamp(freq, 20, 20000),
        gainDb: Number.isFinite(gain) ? clamp(gain, -20, 20) : 0,
        q: Number.isFinite(q) ? clamp(q, 0.2, 15) : 1.0,
      });
    });
    if (bands.length > 0) validatedBands = bands;
  }

  const preGainNum =
    typeof obj.preGainDb === 'number' && Number.isFinite(obj.preGainDb)
      ? clamp(obj.preGainDb, -24, 12)
      : undefined;

  void validatedBands;
  void preGainNum;
  if (validatedModules.length === 0) {
    return null;
  }

  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 48)
      : 'AI Preset';
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 240)
      : validatedModules.map((m) => m.type).join(' → ');

  return {
    id: `ai_preset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    summary,
    modules: validatedModules,
  };
}

function stripJsonCodeBlocks(text: string): string {
  // Remove fenced ```json ... ``` blocks completely so raw JSON is never shown
  let cleaned = text.replace(/```(?:json|JSON)?[\s\S]*?```/g, '').trim();
  // Remove any leftover delimiter fragments
  const startIdx = cleaned.indexOf(PRESET_START_TAG);
  if (startIdx >= 0) {
    cleaned = cleaned.slice(0, startIdx).trim();
  }
  cleaned = cleaned.replace(/<<<END_LOGICONT_PRESET>>>/g, '').trim();
  return cleaned;
}

export function parseAiResponseText(rawText: string): {
  displayText: string;
  preset?: AiTentativePreset;
} {
  let preset: AiTentativePreset | undefined;
  let working = rawText || '';

  // 1. Primary: extract delimited block
  const sIdx = working.indexOf(PRESET_START_TAG);
  const eIdx = working.indexOf(PRESET_END_TAG);
  if (sIdx >= 0 && eIdx > sIdx) {
    const jsonCandidate = working.slice(sIdx + PRESET_START_TAG.length, eIdx).trim();
    working = (working.slice(0, sIdx) + '\n' + working.slice(eIdx + PRESET_END_TAG.length)).trim();
    try {
      const parsed = JSON.parse(jsonCandidate);
      const built = validateAndBuildPreset(parsed);
      if (built) preset = built;
    } catch {
      // Ignore malformed preset block, keep prose only
    }
  }

  // 2. Fallback: check fenced ```json ... ``` block if primary tag wasn't present
  if (!preset) {
    const fenceMatch = working.match(/```(?:json|JSON)\s*([\s\S]*?)```/);
    if (fenceMatch && fenceMatch[1]) {
      try {
        const parsed = JSON.parse(fenceMatch[1].trim());
        const built = validateAndBuildPreset(parsed);
        if (built) preset = built;
      } catch {
        // Ignore
      }
    }
  }

  const displayText = stripJsonCodeBlocks(working);
  return {
    displayText,
    preset,
  };
}

function normalizeOpenAiBaseUrl(raw?: string): string {
  const fallback = 'https://api.openai.com/v1';
  if (!raw || !raw.trim()) return fallback;
  let u = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  if (u.endsWith('/chat/completions')) {
    return u.slice(0, -'/chat/completions'.length);
  }
  return u;
}

function extractErrorDetail(body: string, fallback: string): string {
  if (!body) return fallback;
  try {
    const obj = JSON.parse(body) as Record<string, unknown>;
    if (obj.error && typeof obj.error === 'object') {
      const errObj = obj.error as Record<string, unknown>;
      if (typeof errObj.message === 'string' && errObj.message) return errObj.message;
    }
    if (typeof obj.message === 'string' && obj.message) return obj.message;
  } catch {
    // plain text body
  }
  return body.slice(0, 180) || fallback;
}

export async function callAiProvider(params: {
  aiSettings: AiSettings;
  systemPrompt: string;
  history: AiChatMessage[];
  userText: string;
}): Promise<{ ok: boolean; text: string; error?: string }> {
  const { aiSettings, systemPrompt, history, userText } = params;
  const apiKey = aiSettings.apiKey.trim();
  if (!apiKey) {
    return { ok: false, text: '', error: 'API key is not configured.' };
  }

  const model = aiSettings.model.trim() || DEFAULT_AI_MODELS[aiSettings.provider];
  const recentHistory = history
    .filter((m) => !m.isError && m.text.trim().length > 0)
    .slice(-10);

  const isRetryable = (status: number, err?: string): boolean => {
    if (status === 429 || status === 503 || status === 502 || status === 504) return true;
    const msg = (err || '').toLowerCase();
    return msg.includes('timeout') || msg.includes('timed out') || msg.includes('high demand') || msg.includes('overloaded');
  };

  const postWithRetry = async (
    url: string,
    headers: Record<string, string>,
    body: string
  ) => {
    const delays = [0, 1200];
    let last: HostHttpPostResponse = { ok: false, status: 0, body: '', error: 'Network error' };
    for (let i = 0; i < delays.length; i++) {
      if (delays[i] > 0) {
        await new Promise((r) => setTimeout(r, delays[i]));
      }
      last = await hostHttpPostJson({ url, headers, body });
      if (last.ok) return last;
      if (!isRetryable(last.status, last.error || last.body)) return last;
    }
    return last;
  };

  if (aiSettings.provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const contents = [
      ...recentHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      })),
      { role: 'user', parts: [{ text: userText }] },
    ];

    const generationConfig: Record<string, unknown> = {
      temperature: 0.5,
      maxOutputTokens: 2400,
    };

    const resp = await postWithRetry(
      url,
      {
        'x-goog-api-key': apiKey,
      },
      JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig,
      })
    );

    if (!resp.ok) {
      return {
        ok: false,
        text: '',
        error: `[HTTP ${resp.status}] ${extractErrorDetail(resp.body, resp.error || 'Gemini error')} (model: ${model})`,
      };
    }

    try {
      const data = JSON.parse(resp.body) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join('')
          .trim() ?? '';
      if (!text) return { ok: false, text: '', error: 'Empty response from Gemini.' };
      return { ok: true, text };
    } catch {
      return { ok: false, text: '', error: 'Invalid JSON response from Gemini.' };
    }
  }

  if (aiSettings.provider === 'openai') {
    const base = normalizeOpenAiBaseUrl(aiSettings.baseUrl);
    const url = `${base}/chat/completions`;
    const messages = [
      { role: 'system', content: systemPrompt },
      ...recentHistory.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.text,
      })),
      { role: 'user', content: userText },
    ];

    const resp = await postWithRetry(
      url,
      {
        Authorization: `Bearer ${apiKey}`,
      },
      JSON.stringify({
        model,
        messages,
        temperature: 0.5,
        max_tokens: 2400,
      })
    );

    if (!resp.ok) {
      return {
        ok: false,
        text: '',
        error: `[HTTP ${resp.status}] ${extractErrorDetail(resp.body, resp.error || 'OpenAI error')} (model: ${model})`,
      };
    }

    try {
      const data = JSON.parse(resp.body) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (!text) return { ok: false, text: '', error: 'Empty response from OpenAI API.' };
      return { ok: true, text };
    } catch {
      return { ok: false, text: '', error: 'Invalid JSON response from OpenAI API.' };
    }
  }

  // Anthropic
  const url = 'https://api.anthropic.com/v1/messages';
  const messages = [
    ...recentHistory.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.text,
    })),
    { role: 'user', content: userText },
  ];

  const resp = await postWithRetry(
    url,
    {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    JSON.stringify({
      model,
      system: systemPrompt,
      messages,
      max_tokens: 2400,
      temperature: 0.5,
    })
  );

  if (!resp.ok) {
    return {
      ok: false,
      text: '',
      error: `[HTTP ${resp.status}] ${extractErrorDetail(resp.body, resp.error || 'Anthropic error')} (model: ${model})`,
    };
  }

  try {
    const data = JSON.parse(resp.body) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text =
      data.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('')
        .trim() ?? '';
    if (!text) return { ok: false, text: '', error: 'Empty response from Anthropic.' };
    return { ok: true, text };
  } catch {
    return { ok: false, text: '', error: 'Invalid JSON response from Anthropic.' };
  }
}

export async function askAiAdvisor(params: {
  aiSettings: AiSettings;
  language: 'ja' | 'en';
  shareState: boolean;
  slot: PipelineSlotState;
  focusedEffect: AiEffectContext | null;
  history: AiChatMessage[];
  userText: string;
}): Promise<{ ok: boolean; displayText: string; preset?: AiTentativePreset; error?: string }> {
  const systemPrompt = buildSystemPrompt(
    params.language,
    params.shareState,
    params.shareState ? params.slot : null,
    params.focusedEffect
  );

  const res = await callAiProvider({
    aiSettings: params.aiSettings,
    systemPrompt,
    history: params.history,
    userText: params.userText,
  });

  if (!res.ok) {
    return { ok: false, displayText: '', error: res.error };
  }

  const parsed = parseAiResponseText(res.text);
  const fallbackText =
    params.language === 'en'
      ? 'Prepared a tentative preset below. Lower the volume before toggling it on.'
      : '下に仮プリセットを用意しました。必ず音量を下げてからオンに切り替えてお試しください。';
  return {
    ok: true,
    displayText: parsed.displayText || (parsed.preset ? fallbackText : res.text.trim()),
    preset: parsed.preset,
  };
}

export async function testAiConnection(
  aiSettings: AiSettings,
  language: 'ja' | 'en'
): Promise<{ ok: boolean; message: string }> {
  const res = await callAiProvider({
    aiSettings,
    systemPrompt: 'Respond with exactly: OK',
    history: [],
    userText: 'Connection test',
  });
  if (!res.ok) {
    const rawErr = res.error || '';
    const lower = rawErr.toLowerCase();
    let msg = rawErr || (language === 'en' ? 'Connection failed' : '接続に失敗しました');
    if (lower.includes('high demand') || lower.includes('unavailable') || lower.includes('overloaded') || lower.includes('503')) {
      msg =
        language === 'en'
          ? `Server busy (high demand): ${rawErr}`
          : `API側が一時的に混雑しています: ${rawErr}`;
    } else if (lower.includes('timeout') || lower.includes('timed out')) {
      msg =
        language === 'en'
          ? `Timed out: ${rawErr}`
          : `タイムアウトしました: ${rawErr}`;
    }
    return { ok: false, message: msg };
  }
  return {
    ok: true,
    message:
      language === 'en'
        ? 'Connection succeeded!'
        : '接続テストに成功しました',
  };
}
