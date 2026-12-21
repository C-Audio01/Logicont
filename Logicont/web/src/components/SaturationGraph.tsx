import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';

export type SaturationGraphType =
  | 'Saturation'
  | 'HardClipping'
  | 'HarmonicDistortion'
  | 'DynamicSaturation'
  | 'MultibandSaturation'
  | 'Exciter'
  | 'SubSynth';

interface SaturationGraphProps {
  type: SaturationGraphType;
  params: Record<string, number>;
}

const MIN_FREQ = 10;
const MAX_FREQ = 40000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_SPAN = Math.log10(MAX_FREQ) - LOG_MIN;
const SR = 96000;
const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const LABEL_FREQS = new Set([20, 100, 500, 1000, 5000, 10000, 20000]);

function biquadMagDb(kind: 'lp' | 'hp', fc: number, q: number, fHz: number): number {
  const safeFc = clamp(fc, 10, SR * 0.48);
  const w0 = (2 * Math.PI * safeFc) / SR;
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  let b0 = 1, b1 = 0, b2 = 0;
  if (kind === 'lp') {
    b0 = (1 - cosw0) * 0.5; b1 = 1 - cosw0; b2 = b0;
  } else {
    b0 = (1 + cosw0) * 0.5; b1 = -(1 + cosw0); b2 = b0;
  }
  const a0 = 1 + alpha, a1 = -2 * cosw0, a2 = 1 - alpha;
  const w = (2 * Math.PI * fHz) / SR;
  const cw = Math.cos(w), sw = Math.sin(w), c2w = 2 * cw * cw - 1, s2w = 2 * sw * cw;
  const nR = (b0 + b1 * cw + b2 * c2w) / a0, nI = -(b1 * sw + b2 * s2w) / a0;
  const dR = (a0 + a1 * cw + a2 * c2w) / a0, dI = -(a1 * sw + a2 * s2w) / a0;
  return 10 * Math.log10(Math.max(1e-12, (nR * nR + nI * nI) / Math.max(1e-18, dR * dR + dI * dI)));
}

function stages(idx: number): number {
  const r = Math.round(idx);
  return r <= 0 ? 1 : r === 1 ? 2 : r === 2 ? 3 : 4;
}

function evalTransfer(type: SaturationGraphType, x: number, params: Record<string, number>): number {
  if (type === 'HardClipping') {
    const th = Math.pow(10, clamp(params.threshold ?? -6, -48, 0) / 20);
    return Math.round(params.mode ?? 0) === 1 ? Math.tanh(x / Math.max(0.05, th)) * th : clamp(x, -th, th);
  }
  if (type === 'HarmonicDistortion') {
    const sens = clamp(params.sensitivity ?? 1, 0.1, 5);
    const h2 = (params.secondHarmonic ?? 0) / 100;
    const h3 = (params.thirdHarmonic ?? 0) / 100;
    const h4 = (params.fourthHarmonic ?? 0) / 100;
    const h5 = (params.fifthHarmonic ?? 0) / 100;
    const s = x * sens;
    return (
      x +
      0.15 *
        (h2 * (2 * s * s) +
          h3 * (4 * s * s * s - 3 * s) +
          h4 * (8 * s * s * s * s - 8 * s * s) +
          h5 * (16 * s * s * s * s * s - 20 * s * s * s + 5 * s))
    );
  }
  const drive = clamp(params.drive ?? params.distortionDrive ?? 1.5, 0.1, 10);
  const bias = clamp((params.bias ?? params.distortionBias ?? 0) / 100, -1, 1) * 0.35;
  const mix = clamp((params.mix ?? params.distortionMix ?? 100) / 100, 0, 1);
  const g = Math.pow(10, clamp(params.gain ?? params.outputGain ?? 0, -24, 24) / 20);
  const wet = (Math.tanh((x + bias) * drive) - Math.tanh(bias * drive)) * g;
  return x * (1 - mix) + wet * mix;
}

export const SaturationGraph: React.FC<SaturationGraphProps> = ({ type, params }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cursorT, setCursorT] = useState<number | null>(null);
  const isFreqPlot = type === 'Exciter' || type === 'SubSynth';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = 152;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 28, padR = 8, padT = 8, padB = 18;
    const pw = w - padL - padR, ph = h - padT - padB;
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;

    if (isFreqPlot) {
      const dbRange = 24;
      const fToX = (f: number) => padL + ((Math.log10(clamp(f, MIN_FREQ, MAX_FREQ)) - LOG_MIN) / LOG_SPAN) * pw;
      const dbToY = (db: number) => padT + (1 - (clamp(db, -dbRange, dbRange) + dbRange) / (2 * dbRange)) * ph;

      for (const f of GRID_FREQS) {
        const x = fToX(f);
        ctx.strokeStyle = '#1E232B';
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        if (LABEL_FREQS.has(f)) {
          ctx.fillStyle = '#636B78'; ctx.textAlign = 'center';
          ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x, h - 5);
        }
      }
      for (const db of [-24, -12, 0, 12, 24]) {
        const y = dbToY(db);
        ctx.strokeStyle = db === 0 ? '#2A303B' : '#1E232B';
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = '#636B78'; ctx.textAlign = 'right';
        ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 4, y + 3);
      }

      if (type === 'Exciter') {
        ctx.strokeStyle = '#C99E52'; ctx.lineWidth = 1.9;
        ctx.beginPath();
        for (let i = 0; i <= 200; i++) {
          const t = i / 200;
          const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
          const db = stages(params.highPassSlope ?? 0) * biquadMagDb('hp', params.highPassFrequency ?? 3000, 0.7071, f);
          const x = padL + t * pw, y = dbToY(db);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        // SubSynth: Sub (amber) + Dry (cyan)
        const draw = (fn: (f: number) => number, color: string) => {
          ctx.strokeStyle = color; ctx.lineWidth = 1.75;
          ctx.beginPath();
          for (let i = 0; i <= 200; i++) {
            const t = i / 200;
            const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
            const x = padL + t * pw, y = dbToY(fn(f));
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };
        draw(
          (f) =>
            (params.subLevel ?? 0) +
            stages(params.subHighPassSlope ?? 0) * biquadMagDb('hp', params.subHighPassFrequency ?? 30, 0.7071, f) +
            stages(params.subLowPassSlope ?? 0) * biquadMagDb('lp', params.subLowPassFrequency ?? 110, 0.7071, f),
          '#C99E52',
        );
        draw(
          (f) =>
            (params.dryLevel ?? 0) +
            stages(params.dryHighPassSlope ?? 0) * biquadMagDb('hp', params.dryHighPassFrequency ?? 80, 0.7071, f),
          '#4FA3C7',
        );
      }

      if (cursorT !== null) {
        const cx = padL + cursorT * pw;
        ctx.strokeStyle = 'rgba(201, 158, 82, 0.5)';
        ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ph); ctx.stroke();
      }
      return;
    }

    // Transfer curve (-1..+1)
    ctx.strokeStyle = '#1E232B';
    for (const v of [-1, -0.5, 0, 0.5, 1]) {
      const x = padL + ((v + 1) * 0.5) * pw;
      const y = padT + (1 - (v + 1) * 0.5) * ph;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
    }
    ctx.fillStyle = '#636B78';
    ctx.textAlign = 'right';
    ctx.fillText('+1', padL - 4, padT + 6);
    ctx.fillText('0', padL - 4, padT + ph * 0.5 + 3);
    ctx.fillText('-1', padL - 4, padT + ph);
    ctx.textAlign = 'center';
    ctx.fillText('-1', padL, h - 5);
    ctx.fillText('0', padL + pw * 0.5, h - 5);
    ctx.fillText('+1', padL + pw, h - 5);

    ctx.strokeStyle = '#2A303B';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(padL, padT + ph); ctx.lineTo(padL + pw, padT); ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = type === 'HarmonicDistortion' ? '#C99E52' : '#4FA3C7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i <= 180; i++) {
      const t = i / 180;
      const xIn = -1 + t * 2;
      const yOut = clamp(evalTransfer(type, xIn, params), -1.05, 1.05);
      const x = padL + t * pw;
      const y = padT + (1 - (yOut + 1) * 0.5) * ph;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (cursorT !== null) {
      const xIn = -1 + cursorT * 2;
      const yOut = clamp(evalTransfer(type, xIn, params), -1.05, 1.05);
      const cx = padL + cursorT * pw;
      const cy = padT + (1 - (yOut + 1) * 0.5) * ph;
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.5)';
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ph); ctx.stroke();
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
    }
  }, [type, params, isFreqPlot, cursorT]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pw = Math.max(1, rect.width - 36);
    setCursorT(clamp((e.clientX - rect.left - 28) / pw, 0, 1));
  };

  let headerRight = isFreqPlot ? '10Hz–40kHz (96kHz)' : 'Transfer (-1..+1)';
  if (cursorT !== null) {
    if (isFreqPlot) {
      const f = Math.pow(10, LOG_MIN + cursorT * LOG_SPAN);
      headerRight = f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${f.toFixed(0)} Hz`;
    } else {
      const xIn = -1 + cursorT * 2;
      const yOut = evalTransfer(type, xIn, params);
      headerRight = `in ${xIn.toFixed(2)} → out ${yOut.toFixed(2)}`;
    }
  }

  return (
    <div className="flex flex-col gap-1 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center justify-between text-[10px] font-tnum px-0.5 text-[#636B78]">
        <span>{type === 'SubSynth' ? 'SUB (AMBER) / DRY (CYAN)' : type === 'HarmonicDistortion' ? `H2:${(params.secondHarmonic ?? 0).toFixed(0)} H3:${(params.thirdHarmonic ?? 0).toFixed(0)} H4:${(params.fourthHarmonic ?? 0).toFixed(0)} H5:${(params.fifthHarmonic ?? 0).toFixed(0)}` : type.toUpperCase()}</span>
        <span className={cursorT !== null ? 'text-[#4FA3C7]' : 'text-[#636B78]'}>{headerRight}</span>
      </div>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointer}
        onPointerMove={(e) => { if (e.buttons > 0 || e.pointerType === 'mouse') handlePointer(e); }}
        onPointerLeave={() => setCursorT(null)}
        className="block w-full h-[152px] touch-none rounded-[2px]"
      />
    </div>
  );
};
