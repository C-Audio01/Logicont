import React, { useEffect, useRef, useState } from 'react';

interface LongPressRangeSliderProps {
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  holdMs?: number;
  onChange: (value: number) => void;
}

function snapValue(raw: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, raw));
  if (!Number.isFinite(step) || step <= 0) return clamped;
  const steps = Math.round((clamped - min) / step);
  const snapped = min + steps * step;
  const decimals = Math.max(0, (step.toString().split('.')[1] ?? '').length);
  return Math.min(max, Math.max(min, Number(snapped.toFixed(decimals))));
}

/**
 * Precision range slider that prevents accidental value edits while scrolling.
 * Normal vertical swipes pass straight through to the parent scroll container.
 * Press-and-hold on the thumb/knob unlocks horizontal sliding until release.
 */
export const LongPressRangeSlider: React.FC<LongPressRangeSliderProps> = ({
  min,
  max,
  step,
  value,
  disabled = false,
  holdMs = 260,
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const unlockedRef = useRef(false);
  const [unlocked, setUnlocked] = useState(false);

  const range = max - min;
  const pct = range > 0 ? Math.min(100, Math.max(0, ((value - min) / range) * 100)) : 0;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || range <= 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const next = snapValue(min + ratio * range, min, max, step);
    if (next !== value) {
      onChange(next);
    }
  };

  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    startRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    unlockedRef.current = false;
    clearTimer();

    // Mouse users can grab & drag quickly; touch users must hold briefly to avoid scroll hijack.
    const effectiveHold = e.pointerType === 'mouse' ? 0 : Math.max(150, holdMs);
    if (effectiveHold === 0) {
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      unlockedRef.current = true;
      setUnlocked(true);
      updateFromClientX(e.clientX);
      return;
    }

    const target = e.currentTarget;
    const pid = e.pointerId;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!startRef.current || startRef.current.pointerId !== pid) return;
      unlockedRef.current = true;
      setUnlocked(true);
      try {
        target.setPointerCapture?.(pid);
      } catch {
        // Ignore capture failure on unsupported WebViews
      }
      try {
        navigator.vibrate?.(12);
      } catch {
        // Ignore vibrate failure
      }
    }, effectiveHold);
  };

  const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!startRef.current || startRef.current.pointerId !== e.pointerId) return;

    if (!unlockedRef.current) {
      const dx = Math.abs(e.clientX - startRef.current.x);
      const dy = Math.abs(e.clientY - startRef.current.y);
      if (dx > 8 || dy > 8) {
        // User is scrolling — cancel long-press immediately
        clearTimer();
        startRef.current = null;
      }
      return;
    }

    e.preventDefault();
    updateFromClientX(e.clientX);
  };

  const finishInteraction = (e: React.PointerEvent<HTMLDivElement>) => {
    clearTimer();
    if (unlockedRef.current) {
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore
      }
    }
    startRef.current = null;
    unlockedRef.current = false;
    setUnlocked(false);
  };

  return (
    <div
      ref={trackRef}
      className="relative h-6 flex items-center select-none"
      style={{ touchAction: unlocked ? 'none' : 'pan-y' }}
    >
      {/* Track */}
      <div className="w-full h-1.5 bg-[#0D0F12] rounded-[2px] overflow-hidden pointer-events-none">
        <div
          className={`h-full transition-colors ${
            disabled ? 'bg-[#636B78]' : unlocked ? 'bg-[#C99E52]' : 'bg-[#4FA3C7]'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {/* Thumb / Knob (long-press target) */}
      <div
        role="slider"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={handleThumbPointerDown}
        onPointerMove={handleThumbPointerMove}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
        onContextMenu={(e) => e.preventDefault()}
        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-8 h-7 flex items-center justify-center"
        style={{
          left: `${pct}%`,
          touchAction: unlocked ? 'none' : 'pan-y',
        }}
      >
        <div
          className={`rounded-[2px] border transition-all ${
            disabled
              ? 'w-2.5 h-4 bg-[#636B78] border-[#323846]'
              : unlocked
                ? 'w-3.5 h-5 bg-[#F2F4F7] border-[#C99E52] shadow-[0_0_0_3px_rgba(201,158,82,0.28)]'
                : 'w-2.5 h-4 bg-[#F2F4F7] border-[#4FA3C7]'
          }`}
        />
      </div>
    </div>
  );
};
