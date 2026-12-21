import React, { useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, Search, Star, Trash2, Upload, X } from 'lucide-react';
import type {
  EqPreset,
  FxPreset,
  PresetCategoryFilter,
  PresetSortMode,
} from '../types/dsp';

type BrowserKind = 'eq' | 'fx';

interface PresetBrowserSheetProps {
  language?: 'ja' | 'en';
  open: boolean;
  kind: BrowserKind;
  eqPresets: EqPreset[];
  fxPresets: FxPreset[];
  activeEqPresetId: string | null;
  activeFxPresetId: string | null;
  onSwitchKind: (nextKind: BrowserKind) => void;
  onClose: () => void;
  onApplyPreset: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onDownloadSingle: (id: string) => void;
  onDownloadSingleJson: (id: string) => void;
  onDeletePreset: (id: string) => void;
  onSaveCustom: (name: string) => void;
  onExportAll: () => void;
  onExportAllJson: () => void;
  onImportTxt: (file: File) => void;
  onImportSplitEqTxt?: (fileL: File, fileR: File, customName?: string) => void;
}

const CATEGORY_TABS: PresetCategoryFilter[] = ['All', 'Favorites', 'Stock', 'Custom'];

export const PresetBrowserSheet: React.FC<PresetBrowserSheetProps> = ({
  open,
  kind,
  eqPresets,
  fxPresets,
  activeEqPresetId,
  activeFxPresetId,
  onSwitchKind,
  onClose,
  onApplyPreset,
  onToggleFavorite,
  onDownloadSingle,
  onDownloadSingleJson,
  onDeletePreset,
  onSaveCustom,
  onExportAll,
  onExportAllJson,
  onImportTxt,
  onImportSplitEqTxt,
  language = 'ja',
}) => {
  const isEn = language === 'en';
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PresetCategoryFilter>('All');
  const [sortMode, setSortMode] = useState<PresetSortMode>('recent');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isSavingNew, setIsSavingNew] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [kindMenuOpen, setKindMenuOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const splitFileLInputRef = useRef<HTMLInputElement | null>(null);
  const splitFileRInputRef = useRef<HTMLInputElement | null>(null);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [splitFileL, setSplitFileL] = useState<File | null>(null);
  const [splitFileR, setSplitFileR] = useState<File | null>(null);
  const [splitPresetName, setSplitPresetName] = useState('');

  const presets: (EqPreset | FxPreset)[] = kind === 'eq' ? eqPresets : fxPresets;
  const activePresetId = kind === 'eq' ? activeEqPresetId : activeFxPresetId;

  const filteredPresets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = presets.filter((p) => {
      if (categoryFilter === 'Favorites' && !p.isFavorite) return false;
      if (categoryFilter === 'Stock' && p.category !== 'Stock') return false;
      if (categoryFilter === 'Custom' && p.category !== 'Custom') return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortMode === 'name') {
        return a.name.localeCompare(b.name, 'ja');
      }
      if (sortMode === 'favorites') {
        if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
        return b.lastUsedEpochMs - a.lastUsedEpochMs;
      }
      return b.lastUsedEpochMs - a.lastUsedEpochMs;
    });
  }, [presets, categoryFilter, searchQuery, sortMode]);

  if (!open) return null;

  const titleLabel =
    kind === 'eq'
      ? isEn ? `EQ Presets (${eqPresets.length})` : `EQプリセット (${eqPresets.length}件)`
      : isEn ? `FX Presets (${fxPresets.length})` : `FXプリセット (${fxPresets.length}件)`;

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPresetName.trim();
    if (!trimmed) return;
    onSaveCustom(trimmed);
    setNewPresetName('');
    setIsSavingNew(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70"
      onClick={() => {
        setKindMenuOpen(false);
        onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[680px] h-[84vh] sm:h-[78vh] bg-[#16191E] border-t sm:border border-[#232730] rounded-t-[8px] sm:rounded-[6px] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="relative px-3.5 py-2.5 border-b border-[#232730] flex items-center justify-between gap-2 flex-wrap shrink-0">
          {/* Interactive Title Box (click to open EQ/FX preset selector) */}
          <h2
            role="button"
            tabIndex={0}
            aria-expanded={kindMenuOpen}
            aria-label={isEn ? 'Switch preset type' : 'プリセット種別を切替'}
            onClick={() => setKindMenuOpen((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setKindMenuOpen((v) => !v);
              }
            }}
            className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[13px] font-medium text-[#F2F4F7] whitespace-nowrap flex items-center gap-1.5 cursor-pointer select-none transition-colors"
          >
            <span>{titleLabel}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-[#4FA3C7] transition-transform ${
                kindMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </h2>

          {/* EQ / FX Preset Switcher Dropdown */}
          {kindMenuOpen && (
            <div className="absolute left-3.5 top-12 z-20 min-w-[200px] bg-[#1C2027] border border-[#232730] rounded-[4px] p-1 flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => {
                  onSwitchKind('eq');
                  setConfirmDeleteId(null);
                  setKindMenuOpen(false);
                }}
                className={`h-9 px-3 rounded-[4px] text-[12px] text-left flex items-center justify-between gap-3 transition-colors ${
                  kind === 'eq'
                    ? 'bg-[#1A313D] text-[#4FA3C7] font-medium'
                    : 'text-[#F2F4F7] hover:bg-[#232730]'
                }`}
              >
                <span>{isEn ? 'EQ Presets' : 'EQプリセット'}</span>
                <span className="font-tnum text-[11px] text-[#A1A8B3]">{isEn ? `${eqPresets.length}` : `${eqPresets.length}件`}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSwitchKind('fx');
                  setConfirmDeleteId(null);
                  setKindMenuOpen(false);
                }}
                className={`h-9 px-3 rounded-[4px] text-[12px] text-left flex items-center justify-between gap-3 transition-colors ${
                  kind === 'fx'
                    ? 'bg-[#1A313D] text-[#4FA3C7] font-medium'
                    : 'text-[#F2F4F7] hover:bg-[#232730]'
                }`}
              >
                <span>{isEn ? 'FX Presets' : 'FXプリセット'}</span>
                <span className="font-tnum text-[11px] text-[#A1A8B3]">{isEn ? `${fxPresets.length}` : `${fxPresets.length}件`}</span>
              </button>
            </div>
          )}

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={isEn ? 'Import shared or Channel: L / R file' : '共通または Channel: L / R 表記付きファイルをインポート'}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import</span>
            </button>
            {kind === 'eq' && onImportSplitEqTxt && (
              <button
                type="button"
                onClick={() => {
                  setSplitFileL(null);
                  setSplitFileR(null);
                  setSplitPresetName('');
                  setSplitModalOpen(true);
                }}
                title={isEn ? 'Import separate L and R files as one preset' : 'Lch と Rch を別ファイルで選択して1つのプリセットとしてインポート'}
                className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#4FA3C7]/60 text-[12px] text-[#4FA3C7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{isEn ? 'Split L/R' : 'L/R別'}</span>
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.json,.effetune_preset,text/plain,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportTxt(file);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={onExportAll}
              title={isEn ? 'Export all as Equalizer APO text' : 'Equalizer APO / テキスト形式で全件書き出し'}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>.txt</span>
            </button>

            <button
              type="button"
              onClick={onExportAllJson}
              title={isEn ? 'Export all as EffeTune JSON (.effetune_preset)' : 'EffeTune互換JSON (.effetune_preset) 形式で全件書き出し'}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] text-[#4FA3C7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>JSON</span>
            </button>

            <button
              type="button"
              onClick={() => setIsSavingNew((v) => !v)}
              className="h-8 px-2.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
            >
              {isEn ? '+ Save' : '+ 保存'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              <span>{isEn ? 'Close' : '閉じる'}</span>
            </button>
          </div>
        </div>

        {/* Save Current as Custom Inline Form */}
        {isSavingNew && (
          <form
            onSubmit={handleSaveSubmit}
            className="px-3.5 py-2.5 bg-[#111317] border-b border-[#232730] flex items-center gap-2 shrink-0"
          >
            <input
              autoFocus
              type="text"
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              placeholder={isEn ? 'New preset name...' : '新しいCustomプリセット名...'}
              className="flex-1 h-9 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[13px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />
            <button
              type="submit"
              className="h-9 px-3.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
            >
              {isEn ? 'Save' : '保存確定'}
            </button>
          </form>
        )}

        {/* Search & Filter / Sort Controls */}
        <div className="px-3.5 py-2.5 border-b border-[#232730] flex flex-col gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#636B78] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isEn ? 'Search presets...' : 'プリセット名で検索...'}
                className="w-full h-9 pl-8 pr-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
              />
            </div>

            <select
              aria-label={isEn ? 'Sort by' : '並び替え'}
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as PresetSortMode)}
              className="h-9 px-2.5 bg-[#0D0F12] border border-[#232730] rounded-[4px] text-[12px] text-[#F2F4F7] outline-none shrink-0"
            >
              <option value="recent">{isEn ? 'Recent' : '最近使用順'}</option>
              <option value="name">{isEn ? 'Name' : '名前順'}</option>
              <option value="favorites">{isEn ? 'Favorites' : 'お気に入り優先'}</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto">
            {CATEGORY_TABS.map((tab) => {
              const active = categoryFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setCategoryFilter(tab)}
                  className={`h-7 px-2.5 rounded-[4px] text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                      : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>

        {/* Preset List (1 preset per row) */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#232730]">
          {filteredPresets.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-[#636B78]">
              {isEn ? 'No matching presets' : '該当するプリセットがありません'}
            </div>
          ) : (
            filteredPresets.map((preset) => {
              const isActive = preset.id === activePresetId;
              const isConfirmingDelete = confirmDeleteId === preset.id;
              let metaText: string;
              if (kind === 'eq') {
                const eqPreset = preset as EqPreset;
                const chLabel =
                  eqPreset.targetChannel === 'L'
                    ? 'Channel:L'
                    : eqPreset.targetChannel === 'R'
                    ? 'Channel:R'
                    : eqPreset.bandsR !== null
                    ? 'Channel:L/R'
                    : 'Channel:L+R';
                const fmtPre = (v: number) => {
                  const safe = Number.isFinite(v) ? v : 0;
                  return `${safe >= 0 ? '+' : ''}${safe.toFixed(1)}`;
                };
                const basePre = Number.isFinite(eqPreset.preGainDb) ? eqPreset.preGainDb : 0;
                const pL = Number.isFinite(eqPreset.preGainDbL) ? (eqPreset.preGainDbL as number) : basePre;
                const pR = Number.isFinite(eqPreset.preGainDbR) ? (eqPreset.preGainDbR as number) : basePre;
                const preampLabel =
                  eqPreset.targetChannel === 'L/R' && Math.abs(pL - pR) > 0.05
                    ? `Preamp L ${fmtPre(pL)} / R ${fmtPre(pR)} dB`
                    : `Preamp ${fmtPre(eqPreset.targetChannel === 'R' ? pR : pL)} dB`;
                const bandCount = Array.isArray(eqPreset.bandsL) ? eqPreset.bandsL.length : 0;
                metaText = `${chLabel} · ${preampLabel} · ${bandCount}F · ${preset.category}`;
              } else {
                const fxPreset = preset as FxPreset;
                const modCount = Array.isArray(fxPreset.modules) ? fxPreset.modules.length : 0;
                metaText = `${modCount} modules · ${preset.category}`;
              }

              return (
                <div
                  key={preset.id}
                  className={`min-h-[52px] px-3.5 py-2 flex items-center justify-between gap-2 transition-colors ${
                    isActive ? 'bg-[#1A313D]/60' : 'hover:bg-[#1C2027]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteId(null);
                      onApplyPreset(preset.id);
                    }}
                    className="min-w-0 flex-1 text-left py-0.5"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[13px] font-medium truncate ${
                          isActive ? 'text-[#4FA3C7]' : 'text-[#F2F4F7]'
                        }`}
                      >
                        {preset.name}
                      </span>
                    </div>
                    <div className="text-[11px] font-tnum text-[#636B78] mt-0.5">
                      {metaText}
                    </div>
                  </button>

                  {/* Trailing Actions: Single .txt / .effetune_preset Download, Favorite Star, 2-step Delete */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title={isEn ? 'Export as .txt' : '.txt形式で単体エクスポート'}
                      aria-label={isEn ? `Export ${preset.name} as TXT` : `${preset.name} をTXTエクスポート`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDownloadSingle(preset.id);
                      }}
                      className="h-8 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[11px] font-tnum text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3 h-3" />
                      <span>TXT</span>
                    </button>

                    <button
                      type="button"
                      title={isEn ? 'Export as .effetune_preset (JSON)' : '.effetune_preset (JSON) 形式で単体エクスポート'}
                      aria-label={isEn ? `Export ${preset.name} as JSON` : `${preset.name} をJSONエクスポート`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDownloadSingleJson(preset.id);
                      }}
                      className="h-8 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[11px] font-tnum text-[#4FA3C7] hover:text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3 h-3" />
                      <span>JSON</span>
                    </button>

                    <button
                      type="button"
                      aria-label={isEn ? `Toggle favorite for ${preset.name}` : `${preset.name} お気に入り切替`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(preset.id);
                      }}
                      className="w-9 h-9 rounded-[4px] flex items-center justify-center hover:bg-[#1C2027]"
                    >
                      <Star
                        className={`w-4 h-4 ${
                          preset.isFavorite
                            ? 'fill-[#C99E52] text-[#C99E52]'
                            : 'text-[#636B78] hover:text-[#A1A8B3]'
                        }`}
                      />
                    </button>

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeletePreset(preset.id);
                            setConfirmDeleteId(null);
                          }}
                          className="h-8 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[11px] font-medium text-[#C99E52] whitespace-nowrap shrink-0"
                        >
                          確定
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(null);
                          }}
                          className="h-8 px-2 rounded-[4px] bg-[#1C2027] text-[11px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0"
                        >
                          中止
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={isEn ? `Delete ${preset.name}` : `${preset.name} を削除`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(preset.id);
                        }}
                        className="h-8 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[11px] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{isEn ? 'Delete' : '削除'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {splitModalOpen && onImportSplitEqTxt && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setSplitModalOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
                {isEn ? 'Split L/R EQ Import' : 'L/R別ファイルEQインポート'}
              </h3>
              <button
                type="button"
                aria-label={isEn ? 'Close' : '閉じる'}
                onClick={() => setSplitModalOpen(false)}
                className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#A1A8B3] hover:bg-[#1C2027]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12px] text-[#A1A8B3]">
              {isEn ? 'Choose separate L and R EQ files to import as one split preset.' : 'L側・R側のEQファイルをそれぞれ選択し、1つの左右別プリセットとして読み込みます。'}
            </p>

            <input
              ref={splitFileLInputRef}
              type="file"
              accept=".txt,.json,.effetune_preset,text/plain,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                if (file) setSplitFileL(file);
                e.target.value = '';
              }}
            />
            <input
              ref={splitFileRInputRef}
              type="file"
              accept=".txt,.json,.effetune_preset,text/plain,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                if (file) setSplitFileR(file);
                e.target.value = '';
              }}
            />

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => splitFileLInputRef.current?.click()}
                className="h-10 px-3 rounded-[4px] bg-[#0D0F12] border border-[#232730] hover:border-[#4FA3C7] text-[12px] text-left flex items-center justify-between gap-2"
              >
                <span className="font-tnum text-[#4FA3C7] shrink-0">Lch</span>
                <span className="truncate text-[#F2F4F7]">
                  {splitFileL ? splitFileL.name : (isEn ? 'Choose file...' : 'ファイルを選択...')}
                </span>
              </button>
              <button
                type="button"
                onClick={() => splitFileRInputRef.current?.click()}
                className="h-10 px-3 rounded-[4px] bg-[#0D0F12] border border-[#232730] hover:border-[#4FA3C7] text-[12px] text-left flex items-center justify-between gap-2"
              >
                <span className="font-tnum text-[#C99E52] shrink-0">Rch</span>
                <span className="truncate text-[#F2F4F7]">
                  {splitFileR ? splitFileR.name : (isEn ? 'Choose file...' : 'ファイルを選択...')}
                </span>
              </button>
            </div>

            <input
              type="text"
              value={splitPresetName}
              onChange={(e) => setSplitPresetName(e.target.value)}
              placeholder={isEn ? 'Preset name (defaults to L file)' : 'プリセット名（省略時はLファイル名）'}
              className="h-9 px-2.5 rounded-[4px] bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSplitModalOpen(false)}
                className="h-9 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3]"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="button"
                disabled={!splitFileL || !splitFileR}
                onClick={() => {
                  if (!splitFileL || !splitFileR) return;
                  onImportSplitEqTxt(splitFileL, splitFileR, splitPresetName.trim() || undefined);
                  setSplitModalOpen(false);
                }}
                className="h-9 px-3.5 rounded-[4px] border border-[#4FA3C7] bg-[#1A313D] text-[12px] font-medium text-[#F2F4F7] disabled:opacity-40"
              >
                {isEn ? 'Import' : 'インポート'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
