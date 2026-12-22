import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { clamp } from '../audio/biquadMath';

interface HoldAdjustRowProps {
  label: string;
  displayValue: string;
  rawValue: number;
  min: number;
  max: number;
  unitLabel: string;
  longPressMs: number;
  locked?: boolean;
  language?: 'ja' | 'en';
  decimals?: number;
  onChange: (nextValue: number) => void;
}

export const HoldAdjustRow: React.FC<HoldAdjustRowProps> = ({
  label,
  displayValue,
  rawValue,
  min,
  max,
  unitLabel,
  longPressMs,
  locked = false,
  decimals = 1,
  onChange,
  language = 'ja',
}) => {
  const isEn = language === 'en';
  const [holding, setHolding] = useState(false);
  const [holdHint, setHoldHint] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftText, setDraftText] = useState('');

  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const triggeredRef = useRef(false);

  const clearHoldTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const openNumericDialog = () => {
    setDraftText(decimals === 0 ? String(Math.round(rawValue)) : rawValue.toFixed(decimals));
    setDialogOpen(true);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (locked) {
      setHoldHint(true);
      window.setTimeout(() => setHoldHint(false), 900);
      return;
    }

    triggeredRef.current = false;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    setHolding(true);

    timerRef.current = window.setTimeout(() => {
      triggeredRef.current = true;
      setHolding(false);
      timerRef.current = null;
      openNumericDialog();
    }, longPressMs);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startPosRef.current || timerRef.current === null) return;
    const dist = Math.hypot(e.clientX - startPosRef.current.x, e.clientY - startPosRef.current.y);
    // Cancel hold if user scrolls/moves away — NEVER change value by dragging
    if (dist > 12) {
      clearHoldTimer();
      startPosRef.current = null;
    }
  };

  const handlePointerUp = () => {
    const wasTriggered = triggeredRef.current;
    clearHoldTimer();
    startPosRef.current = null;
    if (!wasTriggered && !locked) {
      setHoldHint(true);
      window.setTimeout(() => setHoldHint(false), 900);
    }
  };

  const commitDraft = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(draftText);
    if (!Number.isNaN(parsed)) {
      const clamped = clamp(parsed, min, max);
      onChange(decimals === 0 ? Math.round(clamped) : Number(clamped.toFixed(decimals)));
    }
    setDialogOpen(false);
  };

  return (
    <>
      <div
        role="button"
        aria-label={isEn ? `${label} hold to enter value` : `${label} 長押しで数値入力`}
        tabIndex={0}
        onKeyDown={(e) => {
          if (locked) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openNumericDialog();
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={(e) => e.preventDefault()}
        className={`relative h-full min-h-0 px-3 py-2 rounded-[4px] flex flex-col justify-center gap-1 select-none overflow-hidden transition-colors duration-100 ${
          locked
            ? 'bg-[#16191E] opacity-75 cursor-not-allowed'
            : holding
            ? 'bg-[#1A313D] cursor-pointer'
            : 'bg-[#16191E] hover:bg-[#1C2027] cursor-pointer'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-[#A1A8B3] whitespace-nowrap">{label}</span>
          <span
            className={`text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap ${
              locked
                ? 'text-[#C99E52]'
                : holding || holdHint
                ? 'text-[#4FA3C7]'
                : 'text-[#636B78]'
            }`}
          >
            {locked ? (
              <>
                <Lock className="w-3 h-3" />
                <span>LOCKED</span>
              </>
            ) : holding ? (
              (isEn ? 'Opening input...' : '入力を開く...')
            ) : holdHint ? (
              (isEn ? 'Hold to type' : '長押しで入力')
            ) : (
              (isEn ? 'Hold input' : '長押し入力')
            )}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[15px] font-tnum font-medium text-[#F2F4F7] tracking-tight">
            {displayValue}
          </span>
          <span className="text-[11px] font-tnum text-[#636B78]">{unitLabel}</span>
        </div>

        {/* Hold progress indicator along bottom edge */}
        <div
          className="absolute bottom-0 left-0 h-[2px] bg-[#4FA3C7]"
          style={{
            width: holding ? '100%' : '0%',
            transition: holding ? `width ${longPressMs}ms linear` : 'width 80ms linear',
          }}
        />
      </div>

      {dialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
          onClick={() => setDialogOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={commitDraft}
            className="w-full max-w-[320px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? `${label} Input` : `${label} 数値入力`}</h3>
              <span className="text-[12px] font-tnum text-[#636B78]">
                {min} – {max} {unitLabel}
              </span>
            </div>
            <input
              autoFocus
              type="number"
              step="any"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onFocus={(e) => e.target.select()}
              className="w-full h-11 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] font-tnum text-[14px] text-[#F2F4F7] outline-none"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setDialogOpen(false)}
                className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                {isEn ? 'Apply' : '適用'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
