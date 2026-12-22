import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';
import { evalTonalBalanceTarget, TONAL_BALANCE_STYLE_NAMES } from '../data/tonalBalanceTargets';

export type EqSimpleGraphType =
  | 'LoPassFilter'
  | 'HiPassFilter'
  | 'BandPassFilter'
  | 'NarrowRange'
  | 'TiltEQ'
  | 'ToneControl'
  | 'FifteenBandGEQ'
  | 'FiveBandDynamicEQ'
  | 'EarphoneCableSim'
  | 'LoudnessEqualizer'
  | 'CombFilter'
  | 'TonalBalanceEQ'
  | 'PhaseSelectEQ';

interface EqResponseGraphProps {
  type: EqSimpleGraphType;
  params: Record<string, number>;
}

const MIN_FREQ = 10;
const MAX_FREQ = 40000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_SPAN = Math.log10(MAX_FREQ) - LOG_MIN;
const SR = 48000;
const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const LABEL_FREQS = new Set([20, 100, 500, 1000, 5000, 10000, 20000]);
const GEQ_15_FREQS = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];

function biquadMagDb(kind: 'lp' | 'hp' | 'pk' | 'ls' | 'hs', fc: number, q: number, gainDb: number, fHz: number): number {
  const safeFc = clamp(fc, 10, SR * 0.495);
  const w0 = (2 * Math.PI * safeFc) / SR;
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (kind === 'lp') {
    b0 = (1 - cosw0) * 0.5; b1 = 1 - cosw0; b2 = b0; a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (kind === 'hp') {
    b0 = (1 + cosw0) * 0.5; b1 = -(1 + cosw0); b2 = b0; a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (kind === 'pk') {
    b0 = 1 + alpha * A; b1 = -2 * cosw0; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cosw0; a2 = 1 - alpha / A;
  } else if (kind === 'ls') {
    const sA = Math.sqrt(Math.max(0, A)), t = 2 * sA * alpha;
    b0 = A * ((A + 1) - (A - 1) * cosw0 + t); b1 = 2 * A * ((A - 1) - (A + 1) * cosw0); b2 = A * ((A + 1) - (A - 1) * cosw0 - t);
    a0 = (A + 1) + (A - 1) * cosw0 + t; a1 = -2 * ((A - 1) + (A + 1) * cosw0); a2 = (A + 1) + (A - 1) * cosw0 - t;
  } else {
    const sA = Math.sqrt(Math.max(0, A)), t = 2 * sA * alpha;
    b0 = A * ((A + 1) + (A - 1) * cosw0 + t); b1 = -2 * A * ((A - 1) + (A + 1) * cosw0); b2 = A * ((A + 1) + (A - 1) * cosw0 - t);
    a0 = (A + 1) - (A - 1) * cosw0 + t; a1 = 2 * ((A - 1) - (A + 1) * cosw0); a2 = (A + 1) - (A - 1) * cosw0 - t;
  }
  const w = (2 * Math.PI * fHz) / SR;
  const cw = Math.cos(w), sw = Math.sin(w), c2w = 2 * cw * cw - 1, s2w = 2 * sw * cw;
  const nR = (b0 + b1 * cw + b2 * c2w) / a0, nI = -(b1 * sw + b2 * s2w) / a0;
  const dR = (a0 + a1 * cw + a2 * c2w) / a0, dI = -(a1 * sw + a2 * s2w) / a0;
  return 10 * Math.log10(Math.max(1e-12, (nR * nR + nI * nI) / Math.max(1e-18, dR * dR + dI * dI)));
}

function stages(idx: number): number {
  const r = Math.round(idx);
  return r <= 0 ? Math.floor(-r / 12) : r;
}

function evalDb(type: EqSimpleGraphType, params: Record<string, number>, f: number): number {
  switch (type) {
    case 'LoPassFilter':
      return stages(params.slope ?? 0) * biquadMagDb('lp', params.frequency ?? 1000, 0.7071, 0, f);
    case 'HiPassFilter':
      return stages(params.slope ?? 0) * biquadMagDb('hp', params.frequency ?? 100, 0.7071, 0, f);
    case 'BandPassFilter':
    case 'NarrowRange':
      return (
        stages(params.highPassSlope ?? 0) * biquadMagDb('hp', params.highPassFrequency ?? 200, 0.7071, 0, f) +
        stages(params.lowPassSlope ?? 0) * biquadMagDb('lp', params.lowPassFrequency ?? 4000, 0.7071, 0, f)
      );
    case 'TiltEQ': {
      const pivot = clamp(params.pivotFrequency ?? 1000, 100, 10000);
      const slope = clamp(params.slope ?? 0, -12, 12);
      return clamp(slope * (Math.log2(Math.max(10, f) / pivot) / 3.5), -18, 18);
    }
    case 'ToneControl':
      return (
        biquadMagDb('ls', 100, 0.7071, params.bass ?? 0, f) +
        biquadMagDb('pk', 1000, 0.85, params.mid ?? 0, f) +
        biquadMagDb('hs', 8000, 0.7071, params.treble ?? 0, f)
      );
    case 'FifteenBandGEQ': {
      let db = 0;
      for (let i = 0; i < 15; i++) {
        const g = params[`bandGain_${i}`] ?? params[`g${i}`] ?? 0;
        if (Math.abs(g) > 0.01) db += biquadMagDb('pk', GEQ_15_FREQS[i], 2.1, g, f);
      }
      return db;
    }
    case 'FiveBandDynamicEQ': {
      const defs = [100, 500, 2000, 6000, 12000];
      let db = 0;
      for (let i = 0; i < 5; i++) {
        if ((params[`enabledBands_${i}`] ?? 1) < 0.5) continue;
        const fc = params[`frequency_${i}`] ?? defs[i];
        const q = params[`q_${i}`] ?? 1.4;
        const g = params[`gain_${i}`] ?? 0;
        const ft = Math.round(params[`filterType_${i}`] ?? 0);
        const kind = ft === 1 ? 'ls' : ft === 2 ? 'hs' : 'pk';
        db += biquadMagDb(kind, fc, q, g, f);
      }
      return db;
    }
    case 'TonalBalanceEQ': {
      const defs = [100, 316, 1000, 3160, 10000];
      const amt = clamp((params.amount ?? 100) / 100, 0, 1.5);
      let db = 0;
      for (let i = 0; i < 5; i++) {
        const en = params[`adjustEnabled[${i}]`] ?? params[`adjustEnabled_${i}`] ?? 1;
        if (en < 0.5) continue;
        const fc = params[`adjustFrequency[${i}]`] ?? params[`adjustFrequency_${i}`] ?? defs[i];
        const q = params[`adjustQ[${i}]`] ?? params[`adjustQ_${i}`] ?? 0.7;
        const g = (params[`adjustGain[${i}]`] ?? params[`adjustGain_${i}`] ?? 0) * amt;
        const ft = Math.round(params[`adjustType[${i}]`] ?? params[`adjustType_${i}`] ?? 0);
        const kind = ft === 1 ? 'ls' : ft === 2 ? 'hs' : 'pk';
        db += biquadMagDb(kind, fc, q, g, f);
      }
      return db;
    }
    case 'LoudnessEqualizer': {
      const amount = clamp((params.amount ?? 50) / 100, 0, 1.5);
      return (
        biquadMagDb('ls', 120, 0.7071, (params.lowFrequencyGain ?? 0) + amount * 6.0, f) +
        biquadMagDb('hs', 7500, 0.7071, (params.highFrequencyGain ?? 0) + amount * 3.5, f)
      );
    }
    case 'CombFilter': {
      const f0 = Math.max(20, params.fundamentalFrequency ?? 440);
      const fb = clamp(params.feedbackGain ?? 0.4, -1, 1);
      const mix = clamp((params.dryWetMix ?? 50) / 100, 0, 1);
      const ff = Math.round(params.combType ?? 1) === 1;
      const delay = SR / f0;
      const n = Math.floor(delay), frac = delay - n;
      const w = 2 * Math.PI * f / SR;
      const re = fb * ((1-frac)*Math.cos(n*w) + frac*Math.cos((n+1)*w));
      const im = -fb * ((1-frac)*Math.sin(n*w) + frac*Math.sin((n+1)*w));
      const den = Math.max(1e-14, (1-re)**2 + im**2);
      const wr = ff ? 1+re : (1-re)/den;
      const wi = ff ? im : im/den;
      return clamp(20*Math.log10(Math.max(1e-6, Math.hypot(1-mix+mix*wr,mix*wi))),-24,24);
    }
    case 'EarphoneCableSim': {
      const rSrc = Math.max(0.01, params.sourceImpedance ?? 1);
      const rBase = Math.max(4, params.nominalImpedance ?? 16);
      const zLoad = rBase + Math.max(0, params.dcResistance ?? 0);
      let zPeak = 0;
      for (let i = 0; i < 2; i++) {
        if ((params[`resonanceEnabled_${i}`] ?? 1) < 0.5) continue;
        const rf = Math.max(20, params[`resonanceFrequency_${i}`] ?? (i === 0 ? 120 : 2500));
        const rq = Math.max(0.3, params[`resonanceQ_${i}`] ?? 2.0);
        const rz = Math.max(0, params[`resonanceImpedance_${i}`] ?? 20);
        const d = (f / rf - rf / f) * rq;
        zPeak += rz / (1 + d * d);
      }
      const baseRatio = zLoad / (rSrc + zLoad);
      const resRatio = (zLoad + zPeak) / (rSrc + zLoad + zPeak);
      return 20 * Math.log10(Math.max(1e-4, resRatio / Math.max(1e-4, baseRatio)));
    }
    case 'PhaseSelectEQ': {
      if ((params.regionEnabled_0 ?? 1) < 0.5) return 0;
      const loOut = params.outerFrequencyLow_0 ?? 80;
      const loCore = params.coreFrequencyLow_0 ?? 160;
      const hiCore = params.coreFrequencyHigh_0 ?? 4000;
      const hiOut = params.outerFrequencyHigh_0 ?? 8000;
      let w = 0;
      if (f >= loCore && f <= hiCore) w = 1;
      else if (f >= loOut && f < loCore && loCore > loOut) w = (f - loOut) / (loCore - loOut);
      else if (f > hiCore && f <= hiOut && hiOut > hiCore) w = (hiOut - f) / (hiOut - hiCore);
      return w * (params.gain ?? 0);
    }
  }
}

export const EqResponseGraph: React.FC<EqResponseGraphProps> = ({ type, params }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cursorFreq, setCursorFreq] = useState<number | null>(null);
  const dbRange = type === 'LoPassFilter' || type === 'HiPassFilter' || type === 'BandPassFilter' || type === 'NarrowRange' ? 30 : type === 'CombFilter' ? 24 : 18;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = 148;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const padL = 28, padR = 6, padT = 8, padB = 18;
    const pw = w - padL - padR, ph = h - padT - padB;
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);

    const fToX = (f: number) => padL + ((Math.log10(clamp(f, MIN_FREQ, MAX_FREQ)) - LOG_MIN) / LOG_SPAN) * pw;
    const dbToY = (db: number) => padT + (1 - (clamp(db, -dbRange, dbRange) + dbRange) / (2 * dbRange)) * ph;

    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;
    for (const f of GRID_FREQS) {
      const x = fToX(f);
      ctx.strokeStyle = '#1E232B';
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      if (LABEL_FREQS.has(f)) {
        ctx.fillStyle = '#636B78'; ctx.textAlign = 'center';
        ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x, h - 5);
      }
    }
    for (const db of [-dbRange, -dbRange / 2, 0, dbRange / 2, dbRange]) {
      const y = dbToY(db);
      ctx.strokeStyle = db === 0 ? '#2A303B' : '#1E232B';
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      ctx.fillStyle = '#636B78'; ctx.textAlign = 'right';
      ctx.fillText(`${db > 0 ? '+' : ''}${Math.round(db)}`, padL - 4, y + 3);
    }

    if (type === 'TonalBalanceEQ') {
      const targetIdx = Math.max(0, Math.min(5, Math.round(params.target ?? 0)));
      const tiltSlope = clamp(params.tiltSlope ?? -6, -18, 0);
      const tiltCorner = Math.max(20, params.tiltCorner ?? 250);
      const targetDbAt = (f: number) => {
        if (targetIdx === 5) {
          return f <= tiltCorner ? 0 : tiltSlope * Math.log2(f / tiltCorner);
        }
        return evalTonalBalanceTarget(targetIdx, f).muRelDb;
      };
      // ±1σ spread band for official 41-band ERB targets (All..Rock)
      if (targetIdx < 5) {
        ctx.fillStyle = 'rgba(201, 158, 82, 0.12)';
        ctx.beginPath();
        for (let i = 0; i <= 140; i++) {
          const t = i / 140;
          const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
          const { muRelDb, sigmaDb } = evalTonalBalanceTarget(targetIdx, f);
          const x = padL + t * pw;
          const y = dbToY(muRelDb + sigmaDb);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        for (let i = 140; i >= 0; i--) {
          const t = i / 140;
          const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
          const { muRelDb, sigmaDb } = evalTonalBalanceTarget(targetIdx, f);
          const x = padL + t * pw;
          const y = dbToY(muRelDb - sigmaDb);
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
      }
      // Dashed gold target curve
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i <= 180; i++) {
        const t = i / 180;
        const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
        const x = padL + t * pw;
        const y = dbToY(targetDbAt(f));
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = '#4FA3C7'; ctx.lineWidth = 1.9;
    ctx.beginPath();
    for (let i = 0; i <= 220; i++) {
      const t = i / 220;
      const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
      const x = padL + t * pw;
      const y = dbToY(evalDb(type, params, f));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (cursorFreq !== null) {
      const cx = fToX(cursorFreq);
      const cy = dbToY(evalDb(type, params, cursorFreq));
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ph); ctx.stroke();
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
    }
  }, [type, params, dbRange, cursorFreq]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pw = Math.max(1, rect.width - 34);
    const t = clamp((e.clientX - rect.left - 28) / pw, 0, 1);
    setCursorFreq(Math.pow(10, LOG_MIN + t * LOG_SPAN));
  };

  const cDb = cursorFreq !== null ? evalDb(type, params, cursorFreq) : null;
  return (
    <div className="flex flex-col gap-1 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center justify-between text-[10px] font-tnum px-0.5 text-[#636B78]">
        <span>
          {type === 'TonalBalanceEQ'
            ? `10Hz–40kHz · ${TONAL_BALANCE_STYLE_NAMES[Math.max(0, Math.min(5, Math.round(params.target ?? 0)))]}`
            : '10Hz–40kHz (96kHz)'}
        </span>
        {cursorFreq !== null && cDb !== null ? (
          <span className="text-[#4FA3C7]">
            {cursorFreq >= 1000 ? `${(cursorFreq / 1000).toFixed(2)}k` : cursorFreq.toFixed(0)}Hz · {cDb >= 0 ? '+' : ''}{cDb.toFixed(1)}dB
          </span>
        ) : (
          <span>±{dbRange} dB</span>
        )}
      </div>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointer}
        onPointerMove={(e) => { if (e.buttons > 0 || e.pointerType === 'mouse') handlePointer(e); }}
        onPointerLeave={() => setCursorFreq(null)}
        className="block w-full h-[148px] touch-none rounded-[2px]"
      />
    </div>
  );
};
