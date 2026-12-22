import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';

interface CompressorGraphProps {
  params: Record<string, number>;
  grDb: number;
  active: boolean;
}

const GRID_DBS = [-48, -36, -24, -12];

// Official EffeTune compressor.js _transferGain(inputDb)
function evalTransferGain(inputDb: number, th: number, rt: number, kn: number, gn: number): number {
  const safeRt = Math.max(0.1, rt);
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

export const CompressorGraph: React.FC<CompressorGraphProps> = ({ params, grDb, active }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cursorDb, setCursorDb] = useState<number | null>(null);

  const th = params.threshold ?? -24;
  const rt = params.ratio ?? 4;
  const kn = Math.max(0, params.knee ?? 3);
  const gn = params.gain ?? 0;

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

    // Background
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);

    // Grid at official -48, -36, -24, -12 dB
    ctx.strokeStyle = '#1E232B';
    ctx.lineWidth = 1;
    for (const db of GRID_DBS) {
      const x = ((db + 60) / 60) * plotW;
      const y = h - ((db + 60) / 60) * h;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
    }

    // Unity diagonal reference
    ctx.strokeStyle = '#2A303B';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(plotW, 0);
    ctx.stroke();
    ctx.setLineDash([]);

    // Transfer curve
    ctx.strokeStyle = '#4FA3C7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    const steps = Math.max(120, Math.floor(plotW));
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * plotW;
      const inDb = (x / plotW) * 60 - 60;
      const outDb = inDb + evalTransferGain(inDb, th, rt, kn, gn);
      const y = h - ((outDb + 60) / 60) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Tick values drawn after the curve so curve never covers them
    ctx.fillStyle = '#636B78';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const db of GRID_DBS) {
      const x = ((db + 60) / 60) * plotW;
      const y = h - ((db + 60) / 60) * h;
      ctx.textAlign = 'right';
      ctx.fillText(`${db}`, 36, y + 3);
      ctx.textAlign = 'center';
      ctx.fillText(`${db}`, x, h - 19);
    }

    // Official axis titles
    ctx.fillStyle = '#9BA3B0';
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Input Level (dB)', plotW / 2, h - 5);

    ctx.save();
    ctx.translate(11, h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Output Level (dB)', 0, 0);
    ctx.restore();

    // Interactive cursor readout point
    if (cursorDb !== null) {
      const cx = ((cursorDb + 60) / 60) * plotW;
      const g = evalTransferGain(cursorDb, th, rt, kn, gn);
      const cy = clamp(h - ((cursorDb + g + 60) / 60) * h, 0, h);
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke();
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0D0F12'; ctx.lineWidth = 1; ctx.stroke();
    }

    // Right-side Gain Reduction strip (matches official updateReductionMeter)
    const mx = plotW;
    ctx.fillStyle = '#080A0D';
    ctx.fillRect(mx, 0, meterW, h);
    ctx.strokeStyle = '#232730';
    ctx.beginPath(); ctx.moveTo(mx + 0.5, 0); ctx.lineTo(mx + 0.5, h); ctx.stroke();

    if (active && Math.abs(grDb) > 0.05) {
      const frac = clamp(Math.abs(grDb) / 24, 0, 1);
      const barH = frac * h;
      ctx.fillStyle = rt < 1 ? '#5EC28A' : '#C99E52';
      ctx.fillRect(mx + 2, 0, meterW - 4, barH);
    }
  }, [th, rt, kn, gn, grDb, active, cursorDb]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - 16);
    const x = clamp(e.clientX - rect.left, 0, plotW);
    setCursorDb((x / plotW) * 60 - 60);
  };

  const readoutGain = cursorDb !== null ? evalTransferGain(cursorDb, th, rt, kn, gn) : null;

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
