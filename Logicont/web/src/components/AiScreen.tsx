import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  BookmarkPlus,
  Loader2,
  Send,
  Settings as SettingsIcon,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiChatMessage,
  AiEffectContext,
  AiSettings,
  AiTentativePreset,
} from '../types/dsp';

interface AiScreenProps {
  aiSettings?: AiSettings;
  language?: 'ja' | 'en';
  messages: AiChatMessage[];
  sending: boolean;
  shareState: boolean;
  onToggleShareState: () => void;
  focusedEffect: AiEffectContext | null;
  onClearFocusedEffect: () => void;
  activePreviewPresetId: string | null;
  onSendMessage: (text: string) => void;
  onClearHistory: () => void;
  onTogglePreviewPreset: (preset: AiTentativePreset) => void;
  onSaveTentativePreset: (messageId: string, preset: AiTentativePreset) => void;
  onOpenSettings: () => void;
}

export const AiScreen: React.FC<AiScreenProps> = ({
  aiSettings,
  language = 'ja',
  messages,
  sending,
  shareState,
  onToggleShareState,
  focusedEffect,
  onClearFocusedEffect,
  activePreviewPresetId,
  onSendMessage,
  onClearHistory,
  onTogglePreviewPreset,
  onSaveTentativePreset,
  onOpenSettings,
}) => {
  const isEn = language === 'en';
  const [input, setInput] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const isConfigured = Boolean(aiSettings?.enabled && aiSettings?.apiKey?.trim());

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending || !isConfigured) return;
    setInput('');
    onSendMessage(trimmed);
  };

  const quickPrompts = focusedEffect
    ? isEn
      ? [
          `Explain ${focusedEffect.type} and how to tune it well.`,
          `Build a subtle preset using ${focusedEffect.type}.`,
          `What effects pair best with ${focusedEffect.type}?`,
        ]
      : [
          `${focusedEffect.type} の役割とコツを教えて`,
          `${focusedEffect.type} を活かした控えめな仮プリセットを作って`,
          `${focusedEffect.type} と相性の良いエフェクト構成を提案して`,
        ]
    : isEn
    ? [
        'Warm vocal & acoustic chain with gentle tube saturation',
        'Punchy bass and wide soundstage for headphones',
        'Review my current setup and suggest improvements',
      ]
    : [
        'ボーカルとアコースティックを温かく聴かせる構成を提案して',
        'ヘッドホン向けに低音を締めて音場を広げる仮プリセットを作って',
        '今の設定をベースに聴き疲れしないバランスに調整して',
      ];

  const volumeWarningText = isEn
    ? '* Volume may change significantly. Lower the volume before switching.'
    : '※ 音量が大きく変わる場合があります。必ず音量を下げてから切り替えてください。';

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* Top Toolbar */}
      <div className="bg-[#16191E] rounded-[6px] px-3 py-2 flex items-center justify-between gap-2 shrink-0 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[#4FA3C7] shrink-0" />
          <span className="text-[13px] font-medium text-[#F2F4F7] whitespace-nowrap">
            {isEn ? 'AI Advisor' : 'AI 相談'}
          </span>
          {isConfigured && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-[3px] bg-[#1A313D] text-[#4FA3C7] truncate max-w-[140px]">
              {aiSettings?.provider === 'gemini'
                ? 'Gemini'
                : aiSettings?.provider === 'anthropic'
                ? 'Anthropic'
                : 'OpenAI'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleShareState}
            className={`h-7 px-2.5 rounded-[4px] text-[11px] font-medium whitespace-nowrap transition-colors ${
              shareState
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            {shareState
              ? isEn
                ? 'Share Chain: ON'
                : '現在構成を共有: ON'
              : isEn
              ? 'Share Chain: OFF'
              : '現在構成を共有: OFF'}
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              title={isEn ? 'Clear chat history' : '履歴をクリア'}
              className="h-7 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center gap-1 text-[11px]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{isEn ? 'Clear' : '消去'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Active Preview Status Banner */}
      {activePreviewPresetId && (
        <div className="bg-[#2B2316] border border-[#C99E52] rounded-[6px] px-3 py-2 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-[12px] text-[#C99E52]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">
              {isEn
                ? 'Tentative preset preview is ON. Turn it OFF to restore your original settings.'
                : '仮プリセットを試聴中です。OFFにすると元の構成へ戻ります。'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const found = messages.find((m) => m.preset?.id === activePreviewPresetId)?.preset;
              if (found) onTogglePreviewPreset(found);
            }}
            className="h-7 px-2.5 rounded-[4px] bg-[#382E1E] border border-[#C99E52] text-[11px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
          >
            {isEn ? 'Restore' : '元に戻す'}
          </button>
        </div>
      )}

      {/* Focused Effect Banner (from Select tab AI button) */}
      {focusedEffect && (
        <div className="bg-[#1A313D]/60 border border-[#4FA3C7]/60 rounded-[6px] px-3 py-2 flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="text-[12px] font-medium text-[#4FA3C7]">
              {isEn
                ? `Focused Effect: ${focusedEffect.type} (${focusedEffect.category})`
                : `相談対象エフェクト: ${focusedEffect.type} (${focusedEffect.category})`}
            </div>
            <div className="text-[11px] text-[#A1A8B3] mt-0.5 line-clamp-2">
              {focusedEffect.description}
            </div>
          </div>
          <button
            type="button"
            onClick={onClearFocusedEffect}
            aria-label={isEn ? 'Clear effect context' : '対象エフェクトを解除'}
            className="w-6 h-6 rounded-[4px] flex items-center justify-center text-[#A1A8B3] hover:text-[#F2F4F7] hover:bg-[#1C2027] shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Unconfigured Guidance */}
      {!isConfigured ? (
        <div className="flex-1 min-h-0 bg-[#16191E] rounded-[6px] p-6 flex flex-col items-center justify-center text-center gap-3">
          <div className="w-11 h-11 rounded-full bg-[#1A313D] border border-[#4FA3C7]/50 flex items-center justify-center text-[#4FA3C7]">
            <Sparkles className="w-5 h-5" />
          </div>
          <div className="max-w-sm">
            <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
              {isEn ? 'Configure AI API Key in Option' : 'Option タブで AI の API キーを設定してください'}
            </h3>
            <p className="text-[12px] text-[#A1A8B3] mt-1.5 leading-relaxed">
              {isEn
                ? 'Enter your own Gemini, OpenAI (or compatible), or Anthropic API key and enable AI to consult on effect chains and audition tentative presets.'
                : 'ご自身の Gemini / OpenAI（互換含む）/ Anthropic の API キーを Option タブで入力して有効化すると、エフェクト構成の相談や仮プリセットの試聴が使えます。'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5"
          >
            <SettingsIcon className="w-3.5 h-3.5" />
            <span>{isEn ? 'Open Option' : 'Option を開く'}</span>
          </button>
        </div>
      ) : (
        <>
          {/* Chat Messages */}
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2.5 pr-0.5">
            {messages.length === 0 ? (
              <div className="bg-[#16191E] rounded-[6px] p-4 flex flex-col gap-3">
                <div className="text-[12px] text-[#A1A8B3] leading-relaxed">
                  {isEn
                    ? 'Ask about effect combinations, sound character, or a specific module. Proposed setups appear as tentative preset cards you can safely audition and save.'
                    : '音の悩みや目指したい音質、個別エフェクトの使い方を相談できます。AIが提案した構成は「仮プリセット」として表示され、そのまま試聴・保存できます。'}
                </div>
                <div className="flex items-start gap-2 rounded-[4px] bg-[#2B2316] border border-[#C99E52]/60 px-2.5 py-2 text-[11px] text-[#C99E52]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{volumeWarningText}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSendMessage(prompt)}
                      disabled={sending}
                      className="text-left px-2.5 py-1.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[12px] text-[#F2F4F7] transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user';
                const preset = msg.preset;
                const isPreviewActive = Boolean(preset && activePreviewPresetId === preset.id);
                const isSaved = Boolean(preset && (preset.savedFxPresetId || preset.savedEqPresetId));

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col gap-1.5 ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-[6px] px-3 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                        isUser
                          ? 'bg-[#1A313D] border border-[#4FA3C7]/40 text-[#F2F4F7]'
                          : msg.isError
                          ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                          : 'bg-[#16191E] border border-[#232730] text-[#F2F4F7]'
                      }`}
                    >
                      {msg.effectType && isUser && (
                        <div className="text-[10px] text-[#4FA3C7] mb-1">
                          {isEn ? `About ${msg.effectType}` : `${msg.effectType} についての相談`}
                        </div>
                      )}
                      {msg.text}
                    </div>

                    {/* Tentative Preset Card (ZERO raw JSON) */}
                    {preset && (
                      <div className="w-full max-w-[96%] bg-[#16191E] border border-[#4FA3C7]/60 rounded-[6px] p-3 flex flex-col gap-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] px-1.5 py-0.5 rounded-[3px] bg-[#1A313D] text-[#4FA3C7] font-medium shrink-0">
                                {isEn ? 'Tentative Preset' : '仮プリセット'}
                              </span>
                              {isPreviewActive && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-[3px] bg-[#2B2316] text-[#C99E52] font-medium shrink-0">
                                  {isEn ? 'Previewing' : '試聴中'}
                                </span>
                              )}
                            </div>
                            <h4 className="text-[13px] font-semibold text-[#F2F4F7] mt-1">
                              {preset.name}
                            </h4>
                            <p className="text-[12px] text-[#A1A8B3] mt-0.5 leading-snug">
                              {preset.summary}
                            </p>
                          </div>
                        </div>

                        {/* Compact human-readable effect list */}
                        <div className="flex flex-wrap gap-1">

                          {preset.modules.map((m, idx) => (
                            <span
                              key={`${m.id}_${idx}`}
                              className={`px-2 py-0.5 rounded-[3px] border text-[11px] ${
                                m.enabled === false
                                  ? 'bg-[#0D0F12] border-[#232730] text-[#636B78] line-through'
                                  : 'bg-[#0D0F12] border-[#232730] text-[#F2F4F7]'
                              }`}
                            >
                              {m.type}
                            </span>
                          ))}
                        </div>

                        {/* Mandatory Volume Warning */}
                        <div className="flex items-start gap-1.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52]/60 px-2.5 py-1.5 text-[11px] text-[#C99E52] leading-snug">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{volumeWarningText}</span>
                        </div>

                        {/* Actions: Preview ON/OFF + Save as Preset */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onTogglePreviewPreset(preset)}
                            className={`h-8 px-3 rounded-[4px] text-[12px] font-medium whitespace-nowrap transition-colors ${
                              isPreviewActive
                                ? 'bg-[#C99E52] text-[#0D0F12]'
                                : 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7] hover:bg-[#213E4D]'
                            }`}
                          >
                            {isPreviewActive
                              ? isEn
                                ? 'Preview ON (Tap to Revert)'
                                : '適用中 ON（タップで元に戻す）'
                              : isEn
                              ? 'Try Preview (ON)'
                              : '仮プリセットを ON にして試聴'}
                          </button>

                          <button
                            type="button"
                            onClick={() => onSaveTentativePreset(msg.id, preset)}
                            className={`h-8 px-3 rounded-[4px] text-[12px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                              isSaved
                                ? 'bg-[#1C2027] border border-[#232730] text-[#4FA3C7]'
                                : 'bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[#F2F4F7]'
                            }`}
                          >
                            {isSaved ? (
                              <>
                                <BookmarkCheck className="w-3.5 h-3.5" />
                                <span>{isEn ? 'Saved' : '保存済'}</span>
                              </>
                            ) : (
                              <>
                                <BookmarkPlus className="w-3.5 h-3.5" />
                                <span>{isEn ? 'Save as Preset' : 'プリセットとして保存'}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {sending && (
              <div className="flex items-center gap-2 bg-[#16191E] border border-[#232730] rounded-[6px] px-3 py-2.5 text-[12px] text-[#A1A8B3] self-start">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#4FA3C7]" />
                <span>{isEn ? 'Thinking...' : '構成を考えています...'}</span>
              </div>
            )}

            <div ref={listEndRef} />
          </div>

          {/* Input Bar */}
          <form onSubmit={handleSubmit} className="flex items-end gap-2 shrink-0 pt-0.5">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              rows={2}
              placeholder={
                focusedEffect
                  ? isEn
                    ? `Ask about ${focusedEffect.type}...`
                    : `${focusedEffect.type} について質問・相談...`
                  : isEn
                  ? 'Describe the sound or effect chain you want...'
                  : '目指したい音質や相談したい内容を入力...'
              }
              className="flex-1 min-h-[42px] max-h-28 px-3 py-2 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[6px] text-[13px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none resize-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label={isEn ? 'Send' : '送信'}
              className={`h-[42px] w-[42px] rounded-[6px] flex items-center justify-center shrink-0 transition-colors ${
                sending || !input.trim()
                  ? 'bg-[#1C2027] text-[#636B78] cursor-not-allowed'
                  : 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7] hover:bg-[#213E4D]'
              }`}
            >
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </button>
          </form>
        </>
      )}
    </div>
  );
};
