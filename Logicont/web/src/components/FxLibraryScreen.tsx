import React, { useMemo, useRef, useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';
import type { FxCategory, FxDefinition } from '../types/dsp';
import { FX_CATALOG, FX_CATEGORIES } from '../data/fxCatalog';

const HIDDEN_FX_TYPES = new Set<string>([
  // Unimplemented / unsupported in real-time stereo DSP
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
  // Analyzers without dedicated UI canvas (Oscilloscope & SpectrumAnalyzer are implemented)
  'AnalogMeter',
  'ChromaSpiral',
  'LevelMeter',
  'NoteSpectrogram',
  'PitchMeter',
  'RhythmAnalyzer',
  'Spectrogram',
  'StereoMeter',
]);

interface FxLibraryScreenProps {
  addedModuleTypes: string[];
  onAddModule: (type: string) => void;
  onAskAiAboutEffect?: (def: FxDefinition) => void;
  language?: 'ja' | 'en';
}

export const FxLibraryScreen: React.FC<FxLibraryScreenProps> = ({
  addedModuleTypes,
  onAddModule,
  onAskAiAboutEffect,
  language = 'ja',
}) => {
  const isEn = language === 'en';
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<FxCategory>('All');
  const [detailDef, setDetailDef] = useState<FxDefinition | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);

  const clearPress = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    pressStartRef.current = null;
  };

  const handleNamePointerDown = (item: FxDefinition, e: React.PointerEvent) => {
    clearPress();
    pressStartRef.current = { x: e.clientX, y: e.clientY };
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null;
      setDetailDef(item);
      try { navigator.vibrate?.(12); } catch {}
    }, 350);
  };

  const handleNamePointerMove = (e: React.PointerEvent) => {
    if (!pressStartRef.current) return;
    if (
      Math.abs(e.clientX - pressStartRef.current.x) > 8 ||
      Math.abs(e.clientY - pressStartRef.current.y) > 8
    ) {
      clearPress();
    }
  };

  const countByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of addedModuleTypes) {
      map.set(t, (map.get(t) ?? 0) + 1);
    }
    return map;
  }, [addedModuleTypes]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return FX_CATALOG.filter((item) => {
      if (HIDDEN_FX_TYPES.has(item.type)) return false;
      if (selectedCategory !== 'All' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.type.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.descriptionJa?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [searchQuery, selectedCategory]);

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* Search Field */}
      <div className="relative shrink-0">
        <Search className="w-4 h-4 text-[#636B78] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={isEn ? 'Search effects or categories...' : 'エフェクト名・カテゴリを検索...'}
          className="w-full h-10 pl-9 pr-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[13px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
        />
      </div>

      {/* Category Filter Buttons */}
      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap pb-0.5 shrink-0">
        {FX_CATEGORIES.map((cat) => {
          const active = selectedCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`h-8 px-2.5 rounded-[4px] text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                  : 'bg-[#16191E] text-[#A1A8B3] hover:bg-[#1C2027] hover:text-[#F2F4F7]'
              }`}
            >
              {cat}
            </button>
          );
        })}
      </div>

      <div className="text-[11px] text-[#636B78] px-0.5 shrink-0">
        {isEn ? 'Long-press an effect name to view full description' : 'エフェクト名を長押しすると説明の全文を表示します'}
      </div>

      {/* Library List */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 pb-2">
        {filtered.length === 0 ? (
          <div className="bg-[#16191E] rounded-[6px] p-6 text-center text-[13px] text-[#636B78]">
            {isEn ? 'No matching effects found' : '一致するエフェクトが見つかりません'}
          </div>
        ) : (
          filtered.map((item) => {
            const count = countByType.get(item.type) ?? 0;
            return (
              <div
                key={item.type}
                className="bg-[#16191E] rounded-[4px] px-3 py-2.5 flex items-center justify-between gap-3"
              >
                <div
                  className="min-w-0 flex-1 select-none"
                  onPointerDown={(e) => handleNamePointerDown(item, e)}
                  onPointerMove={handleNamePointerMove}
                  onPointerUp={clearPress}
                  onPointerCancel={clearPress}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-[#F2F4F7] truncate">
                      {item.type}
                    </span>
                    <span className="text-[11px] text-[#636B78] shrink-0">
                      · {item.category}
                    </span>
                    {count > 0 && (
                      <span className="px-1.5 py-0.5 rounded-[3px] bg-[#2B2316] text-[10px] font-tnum text-[#C99E52] shrink-0">
                        ×{count}
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-[#A1A8B3] truncate mt-0.5">
                    {isEn ? item.description : (item.descriptionJa ?? item.description)}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {onAskAiAboutEffect && (
                    <button
                      type="button"
                      onClick={() => onAskAiAboutEffect(item)}
                      title={isEn ? `Ask AI about ${item.type}` : `${item.type} についてAIに相談`}
                      className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[11px] font-medium text-[#4FA3C7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>AI</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onAddModule(item.type)}
                    className="h-8 px-3 rounded-[4px] border border-[#4FA3C7] bg-[#1A313D] text-[12px] font-medium text-[#F2F4F7] hover:bg-[#213E4D] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <span>{isEn ? '+ Add' : '+ 追加'}</span>
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Full Description Modal */}
      {detailDef && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setDetailDef(null)}
        >
          <div
            className="w-full max-w-md bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#F2F4F7]">
                  {detailDef.type}
                </h3>
                <div className="text-[11px] text-[#4FA3C7] mt-0.5">
                  {detailDef.category}
                </div>
              </div>
              <button
                type="button"
                aria-label={isEn ? 'Close' : '閉じる'}
                onClick={() => setDetailDef(null)}
                className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#A1A8B3] hover:bg-[#1C2027] hover:text-[#F2F4F7] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[13px] leading-relaxed text-[#F2F4F7] whitespace-pre-wrap">
              {isEn ? detailDef.description : (detailDef.descriptionJa ?? detailDef.description)}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              {onAskAiAboutEffect && (
                <button
                  type="button"
                  onClick={() => {
                    onAskAiAboutEffect(detailDef);
                    setDetailDef(null);
                  }}
                  className="h-9 px-3 rounded-[4px] bg-[#1C2027] border border-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isEn ? 'Ask AI' : 'AIに相談'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setDetailDef(null)}
                className="h-9 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7]"
              >
                {isEn ? 'Close' : '閉じる'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onAddModule(detailDef.type);
                  setDetailDef(null);
                }}
                className="h-9 px-3.5 rounded-[4px] border border-[#4FA3C7] bg-[#1A313D] text-[12px] font-medium text-[#F2F4F7]"
              >
                {isEn ? '+ Add' : '+ 追加'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
