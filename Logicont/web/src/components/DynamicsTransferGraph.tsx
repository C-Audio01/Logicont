import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';

export type DynamicsGraphMode = 'Compressor' | 'Expander' | 'Gate';

interface DynamicsTransferGraphProps {
  mode: DynamicsGraphMode;
  params: Record<string, number>;
  grDb: number;
  active: boolean;
}

// Official EffeTune _transferGain formulas (compressor.js, expander.js, gate.js)
function evalOfficialTransferGain(
  mode: DynamicsGraphMode,
  inputDb: number,
  th: number,
  rt: number,
  kn: number,
  gn: number,
): number {
  const safeRt = Math.max(0.05, rt);
  if (mode === 'Compressor') {
    const diff = inputDb - th;
    let gainReduction = 0;
    if (diff >= kn * 0.5) {
      gainReduction = diff * (1 - 1 / safeRt);
    } else if (diff > -kn * 0.5 && kn > 0) {
      const t = (diff + kn * 0.5) / kn;
      gainReduction = (1 - 1 / safeRt) * kn * t * t * 0.5;
    }
    return clamp(gn - gainReduction, -60, 20);
  }
  if (mode === 'Expander') {
    const diff = inputDb - th;
    let gainBoost = 0;
    if (diff <= -kn * 0.5) {
      gainBoost = diff * (rt - 1);
    } else if (diff < kn * 0.5 && kn > 0) {
      const t = (diff + kn * 0.5) / kn;
      gainBoost = (-kn * 0.5) * (rt - 1) * (1 - t) * (1 - t);
    }
    return clamp(gainBoost + gn, -60, 20);
  }
  // Gate (official gate.js -96..0 dB axis)
  const diff = th - inputDb;
  let gainReduction = 0;
  if (rt !== 1 && diff > -kn * 0.5) {
    if (diff >= kn * 0.5) {
      gainReduction = diff * (rt - 1);
    } else if (kn > 0) {
      const t = (diff + kn * 0.5) / kn;
      gainReduction = (rt - 1) * kn * t * t * 0.5;
    }
  }
  return gn - gainReduction;
}

export const DynamicsTransferGraph: React.FC<DynamicsTransferGraphProps> = ({
  mode,
  params,
  grDb,
  active,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cursorDb, setCursorDb] = useState<number | null>(null);

  const th = params.threshold ?? -24;
  const rt = params.ratio ?? (mode === 'Gate' ? 10 : 4);
  const kn = Math.max(0, params.knee ?? 3);
  const gn = params.gain ?? 0;
  const minDb = mode === 'Gate' ? -96 : -60;
  const spanDb = -minDb;
  const gridDbs = mode === 'Gate' ? [-72, -48, -24] : [-48, -36, -24, -12];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = 196;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const meterW = 16;
    const plotW = w - meterW;

    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);

    // Grid
    ctx.strokeStyle = '#1E232B';
    ctx.lineWidth = 1;
    for (const db of gridDbs) {
      const x = ((db - minDb) / spanDb) * plotW;
      const y = h - ((db - minDb) / spanDb) * h;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
    }

    // Unity diagonal reference
    ctx.strokeStyle = '#2A303B';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(plotW, 0); ctx.stroke();
    ctx.setLineDash([]);

    // Official transfer curve
    ctx.strokeStyle = mode === 'Expander' ? '#5EC28A' : '#4FA3C7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    const steps = Math.max(120, Math.floor(plotW));
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * plotW;
      const inDb = (x / plotW) * spanDb + minDb;
      const outDb = inDb + evalOfficialTransferGain(mode, inDb, th, rt, kn, gn);
      const y = h - ((outDb - minDb) / spanDb) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Tick values drawn after the curve
    ctx.fillStyle = '#636B78';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const db of gridDbs) {
      const x = ((db - minDb) / spanDb) * plotW;
      const y = h - ((db - minDb) / spanDb) * h;
      ctx.textAlign = 'right';
      ctx.fillText(`${db}`, 36, y + 3);
      ctx.textAlign = 'center';
      ctx.fillText(`${db}`, x, h - 19);
    }

    // Official axis titles
    ctx.fillStyle = '#9BA3B0';
    ctx.textAlign = 'center';
    ctx.fillText('Input Level (dB)', plotW / 2, h - 5);
    ctx.save();
    ctx.translate(11, h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Output Level (dB)', 0, 0);
    ctx.restore();

    // Interactive cursor dot
    if (cursorDb !== null) {
      const cx = ((cursorDb - minDb) / spanDb) * plotW;
      const g = evalOfficialTransferGain(mode, cursorDb, th, rt, kn, gn);
      const cy = clamp(h - ((cursorDb + g - minDb) / spanDb) * h, 0, h);
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke();
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0D0F12'; ctx.lineWidth = 1; ctx.stroke();
    }

    // Right-side GR / boost strip
    const mx = plotW;
    ctx.fillStyle = '#080A0D';
    ctx.fillRect(mx, 0, meterW, h);
    ctx.strokeStyle = '#232730';
    ctx.beginPath(); ctx.moveTo(mx + 0.5, 0); ctx.lineTo(mx + 0.5, h); ctx.stroke();
    if (active && Math.abs(grDb) > 0.05) {
      const barH = clamp(Math.abs(grDb) / (mode === 'Gate' ? 48 : 24), 0, 1) * h;
      ctx.fillStyle = mode === 'Expander' || (mode === 'Compressor' && rt < 1) ? '#5EC28A' : '#C99E52';
      ctx.fillRect(mx + 2, 0, meterW - 4, barH);
    }
  }, [mode, th, rt, kn, gn, grDb, active, cursorDb, minDb, spanDb, gridDbs]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - 16);
    const x = clamp(e.clientX - rect.left, 0, plotW);
    setCursorDb((x / plotW) * spanDb + minDb);
  };

  const readoutGain = cursorDb !== null ? evalOfficialTransferGain(mode, cursorDb, th, rt, kn, gn) : null;

  return (
    <div className="flex flex-col gap-1 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center justify-between text-[10px] font-tnum px-0.5">
        {cursorDb !== null && readoutGain !== null ? (
          <div className="flex items-center gap-2">
            <span className="text-[#9BA3B0]">in {cursorDb.toFixed(1)} dB</span>
            <span className="text-[#4FA3C7]">out {(cursorDb + readoutGain).toFixed(1)} dB</span>
            <span className="text-[#F2F4F7]">
              Gain {readoutGain >= 0 ? '+' : ''}
              {readoutGain.toFixed(1)} dB
            </span>
          </div>
        ) : (
          <span className="text-[#636B78]">TH {th.toFixed(1)} dB · {rt.toFixed(1)}:1 · KN {kn.toFixed(1)} dB</span>
        )}
        <span className="text-[#C99E52]">{active ? `GR -${Math.abs(grDb).toFixed(1)}` : 'GR 0.0'}</span>
      </div>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointer}
        onPointerMove={(e) => { if (e.buttons > 0 || e.pointerType === 'mouse') handlePointer(e); }}
        onPointerLeave={() => setCursorDb(null)}
        className="block w-full h-[196px] touch-none rounded-[2px]"
      />
    </div>
  );
};
