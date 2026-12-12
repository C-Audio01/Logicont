import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { FxCategory } from '../types/dsp';
import { FX_CATALOG, FX_CATEGORIES } from '../data/fxCatalog';

interface FxLibraryScreenProps {
  addedModuleTypes: string[];
  onAddModule: (type: string) => void;
}

export const FxLibraryScreen: React.FC<FxLibraryScreenProps> = ({
  addedModuleTypes,
  onAddModule,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<FxCategory>('All');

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
      if (selectedCategory !== 'All' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.type.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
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
          placeholder="エフェクト名・カテゴリを検索..."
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

      {/* Library List (supports multi-instance stacking for all FX types & Section) */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 pb-2">
        {filtered.length === 0 ? (
          <div className="bg-[#16191E] rounded-[6px] p-6 text-center text-[13px] text-[#636B78]">
            一致するエフェクトが見つかりません
          </div>
        ) : (
          filtered.map((item) => {
            const count = countByType.get(item.type) ?? 0;
            return (
              <div
                key={item.type}
                className="bg-[#16191E] rounded-[4px] px-3 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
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
                    {item.description}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onAddModule(item.type)}
                  className="h-8 px-3 rounded-[4px] border border-[#4FA3C7] bg-[#1A313D] text-[12px] font-medium text-[#F2F4F7] hover:bg-[#213E4D] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                >
                  <span>+ 追加</span>
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
