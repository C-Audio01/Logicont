import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';

export type SpecialtyGraphType =
  | 'AutoLeveler'
  | 'MultibandCompressor'
  | 'MultibandExpander'
  | 'MultibandTransient'
  | 'PowerAmpSag'
  | 'TransientShaper'
  | 'AMRadioSimulator'
  | 'FMRadioSimulator'
  | 'SWRadioSimulator'
  | 'TVAudioSimulator'
  | 'DSD64IMDSimulator'
  | 'VinylSimulator'
  | 'ClickRemover'
  | 'ClipRestorer'
  | 'HumRemover'
  | 'IRReverb';

interface SpecialtyGraphProps {
  type: SpecialtyGraphType;
  params: Record<string, number>;
}

const MIN_FREQ = 10;
const MAX_FREQ = 40000;
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_SPAN = Math.log10(MAX_FREQ) - LOG_MIN;
const SR = 96000;
const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const LABEL_FREQS = new Set([20, 100, 500, 1000, 5000, 10000, 20000]);

function biquadMagDb(kind: 'lp' | 'hp' | 'pk', fc: number, q: number, gainDb: number, fHz: number): number {
  const safeFc = clamp(fc, 10, SR * 0.48);
  const w0 = (2 * Math.PI * safeFc) / SR;
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1 + alpha, a1 = -2 * cosw0, a2 = 1 - alpha;
  if (kind === 'lp') {
    b0 = (1 - cosw0) * 0.5; b1 = 1 - cosw0; b2 = b0;
  } else if (kind === 'hp') {
    b0 = (1 + cosw0) * 0.5; b1 = -(1 + cosw0); b2 = b0;
  } else {
    b0 = 1 + alpha * A; b1 = -2 * cosw0; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a2 = 1 - alpha / A;
  }
  const w = (2 * Math.PI * fHz) / SR;
  const cw = Math.cos(w), sw = Math.sin(w), c2w = 2 * cw * cw - 1, s2w = 2 * sw * cw;
  const nR = (b0 + b1 * cw + b2 * c2w) / a0, nI = -(b1 * sw + b2 * s2w) / a0;
  const dR = (a0 + a1 * cw + a2 * c2w) / a0, dI = -(a1 * sw + a2 * s2w) / a0;
  return 10 * Math.log10(Math.max(1e-12, (nR * nR + nI * nI) / Math.max(1e-18, dR * dR + dI * dI)));
}

export const SpecialtyGraph: React.FC<SpecialtyGraphProps> = ({ type, params }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cursorT, setCursorT] = useState<number | null>(null);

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

    const drawFreqGrid = (dbRange: number) => {
      for (const f of GRID_FREQS) {
        const x = padL + ((Math.log10(f) - LOG_MIN) / LOG_SPAN) * pw;
        ctx.strokeStyle = '#1E232B';
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        if (LABEL_FREQS.has(f)) {
          ctx.fillStyle = '#636B78'; ctx.textAlign = 'center';
          ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x, h - 5);
        }
      }
      for (const db of [-dbRange, 0, dbRange]) {
        const y = padT + (1 - (db + dbRange) / (2 * dbRange)) * ph;
        ctx.strokeStyle = db === 0 ? '#2A303B' : '#1E232B';
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = '#636B78'; ctx.textAlign = 'right';
        ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 4, y + 3);
      }
    };

    if (type === 'AutoLeveler') {
      const target = clamp(params.targetLufs ?? -18, -48, 0);
      const maxG = clamp(params.maxGain ?? 12, 0, 36);
      const minG = clamp(params.minGain ?? -12, -36, 0);
      const gate = clamp(params.noiseGate ?? -50, -80, -10);
      for (const db of [-60, -45, -30, -15, 0]) {
        const x = padL + ((db + 60) / 60) * pw;
        const y = padT + (1 - (db + 60) / 60) * ph;
        ctx.strokeStyle = '#1E232B';
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = '#636B78'; ctx.textAlign = 'center'; ctx.fillText(`${db}`, x, h - 5);
        ctx.textAlign = 'right'; ctx.fillText(`${db}`, padL - 4, y + 3);
      }
      ctx.strokeStyle = '#2A303B'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, padT + ph); ctx.lineTo(padL + pw, padT); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#5EC28A'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 140; i++) {
        const inDb = -60 + (i / 140) * 60;
        const outDb = inDb < gate ? inDb : clamp(inDb + clamp(target - inDb, minG, maxG), -60, 0);
        const x = padL + ((inDb + 60) / 60) * pw;
        const y = padT + (1 - (outDb + 60) / 60) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else if (type === 'ClipRestorer') {
      const th = Math.pow(10, clamp(params.threshold ?? -1, -24, 0) / 20);
      const og = Math.pow(10, clamp(params.outputGain ?? 0, -24, 12) / 20);
      ctx.strokeStyle = '#2A303B'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, padT + ph); ctx.lineTo(padL + pw, padT); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#5EC28A'; ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 140; i++) {
        const xIn = -1 + (i / 140) * 2;
        const a = Math.abs(xIn);
        const yOut = clamp((a > th ? Math.sign(xIn) * (th + (a - th) * 1.45) : xIn) * og, -1.05, 1.05);
        const x = padL + (i / 140) * pw;
        const y = padT + (1 - (yOut + 1) * 0.5) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else if (type === 'PowerAmpSag' || type === 'TransientShaper' || type === 'IRReverb' || type === 'ClickRemover') {
      ctx.strokeStyle = '#1E232B';
      for (let i = 0; i <= 4; i++) {
        const x = padL + (i / 4) * pw, y = padT + (i / 4) * ph;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      }
      ctx.strokeStyle = type === 'PowerAmpSag' ? '#C99E52' : type === 'ClickRemover' ? '#E06C75' : '#4FA3C7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 160; i++) {
        const t = i / 160;
        let v = 0.5;
        if (type === 'PowerAmpSag') {
          const sens = clamp(params.sagSensitivity ?? 50, 0, 100) / 100;
          const stab = clamp(params.powerStability ?? 50, 0, 100) / 100;
          const depth = sens * (1 - stab * 0.65) * 0.7;
          v = t < 0.12 ? 0.9 : 0.9 - depth * (1 - Math.exp(-(t - 0.12) * 6)) * Math.exp(-(t - 0.12) * 1.4);
        } else if (type === 'TransientShaper') {
          const tg = clamp(params.transientGain ?? 0, -18, 18) / 18;
          const sg = clamp(params.sustainGain ?? 0, -18, 18) / 18;
          const fast = Math.exp(-t * (10 / Math.max(0.5, (params.fastAttack ?? 1) * 0.25 + 1)));
          const slow = Math.exp(-t * 2.2) * (1 - Math.exp(-t * 14));
          v = clamp(0.15 + 0.55 * (Math.exp(-t * 3.0) + tg * 0.45 * fast + sg * 0.4 * slow), 0.02, 0.98);
        } else if (type === 'IRReverb') {
          const pre = clamp((params.preDelay ?? 0) / 200, 0, 0.4);
          const wet = clamp(Math.pow(10, clamp(params.wetLevel ?? -6, -48, 6) / 20), 0.05, 1.5);
          if (t < pre) v = (params.dryEnabled ?? 1) >= 0.5 && t < 0.03 ? 0.9 : 0.05;
          else v = clamp(0.05 + 0.85 * Math.min(1, wet) * Math.exp(-(t - pre) * 4.2), 0.02, 0.98);
        } else {
          const sens = clamp(params.sensitivity ?? 50, 0, 100) / 100;
          const th = 0.85 - sens * 0.55;
          const pulse = Math.exp(-Math.pow((t - 0.5) / 0.025, 2));
          v = Math.min(0.95, 0.18 + pulse * 0.82);
          if (i === 0) {
            ctx.save(); ctx.strokeStyle = '#C99E52'; ctx.setLineDash([3, 3]);
            const ty = padT + (1 - th) * ph;
            ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(padL + pw, ty); ctx.stroke();
            ctx.restore();
          }
        }
        const x = padL + t * pw, y = padT + (1 - clamp(v, 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    } else if (type === 'MultibandCompressor' || type === 'MultibandExpander' || type === 'MultibandTransient') {
      drawFreqGrid(18);
      const xovers = type === 'MultibandTransient'
        ? [params.frequency1 ?? 250, params.frequency2 ?? 2500]
        : [params.frequency1 ?? 120, params.frequency2 ?? 600, params.frequency3 ?? 2500, params.frequency4 ?? 8000];
      ctx.strokeStyle = '#C99E52'; ctx.setLineDash([3, 3]);
      for (const fx of xovers) {
        const x = padL + clamp((Math.log10(Math.max(MIN_FREQ, fx)) - LOG_MIN) / LOG_SPAN, 0, 1) * pw;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      }
      ctx.setLineDash([]);
      const gShift = type === 'MultibandTransient' ? clamp(params.transientGain ?? 0, -18, 18) : clamp(params.gain ?? 0, -18, 18);
      const yMid = padT + ph * 0.5 - (gShift / 18) * (ph * 0.5);
      ctx.strokeStyle = '#4FA3C7'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(padL, yMid); ctx.lineTo(padL + pw, yMid); ctx.stroke();
    } else {
      // Frequency-domain: HumRemover, AM/FM/SW/TV Radio, VinylSimulator, DSD64IMDSimulator
      const dbRange = 30;
      drawFreqGrid(dbRange);
      ctx.strokeStyle = type === 'HumRemover' ? '#E06C75' : type === 'AMRadioSimulator' || type === 'SWRadioSimulator' || type === 'VinylSimulator' ? '#C99E52' : '#4FA3C7';
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      for (let i = 0; i <= 220; i++) {
        const t = i / 220;
        const f = Math.pow(10, LOG_MIN + t * LOG_SPAN);
        let db = 0;
        if (type === 'HumRemover') {
          const f0 = Math.max(20, params.frequency ?? 60);
          const harmonics = clamp(Math.round(params.harmonics ?? 5), 1, 16);
          const q = 14 + clamp((params.trackingSpeed ?? 50) / 100, 0, 1) * 18;
          for (let hIdx = 1; hIdx <= harmonics; hIdx++) {
            const fh = f0 * hIdx;
            if (fh > 20000) break;
            const d = (f / fh - fh / f) * q;
            db -= 24 / (1 + d * d);
          }
        } else if (type === 'AMRadioSimulator' || type === 'SWRadioSimulator') {
          const txBw = clamp(params.txBandwidth ?? (type === 'AMRadioSimulator' ? 6 : 4.5), 2, 10);
          const ifBw = clamp(params.ifBandwidth ?? (type === 'AMRadioSimulator' ? 12 : 6), 2, 20);
          const tRatio = clamp(Math.abs(params.tuning ?? 0) / Math.max(0.5, ifBw * 0.5), 0, 2.5);
          const spk = Math.round(params.speaker ?? (type === 'AMRadioSimulator' ? 2 : 1));
          db =
            biquadMagDb('hp', (type === 'SWRadioSimulator' && Math.round(params.mode ?? 0) !== 0 ? 320 : 200) + tRatio * 180, 0.7071, 0, f) +
            biquadMagDb('lp', clamp(Math.min(txBw, ifBw * 0.55) * 1000 * (1 - tRatio * 0.25), 500, 18000), 0.7071, 0, f);
          if (spk === 1) db += biquadMagDb('hp', 380, 0.85, 0, f) + biquadMagDb('lp', 3200, 0.9, 0, f);
          else if (spk === 2) db += biquadMagDb('hp', 180, 0.75, 0, f) + biquadMagDb('lp', 4800, 0.8, 0, f);
        } else if (type === 'FMRadioSimulator' || type === 'TVAudioSimulator') {
          const ifBw = clamp(params.ifBandwidth ?? 230, 80, 240);
          const tRatio = clamp(Math.abs(params.tuning ?? 0) / Math.max(10, ifBw * 0.5), 0, 2.5);
          const stdIdx = Math.round(params.standard ?? 0);
          const baseLp = type === 'TVAudioSimulator' ? (stdIdx === 6 ? 11000 : stdIdx === 7 ? 9500 : stdIdx === 4 || stdIdx === 5 ? 15000 : 14000) : 15500;
          db =
            biquadMagDb('hp', type === 'FMRadioSimulator' ? 30 : 45, 0.7071, 0, f) +
            biquadMagDb('lp', clamp(Math.min(baseLp, ifBw * 65 * (1 - tRatio * 0.18)), 2500, 18000), 0.7071, 0, f);
        } else if (type === 'VinylSimulator') {
          const hf = clamp(params.highFrequencyCutoff ?? 16000, 4000, 22000);
          const innerLoss = clamp((12 - clamp(params.radius ?? 10, 4, 15)) * 0.9 + (Math.round(params.speed ?? 0) === 0 ? 0.5 : 0), 0, 8);
          db =
            biquadMagDb('hp', 22, 0.7071, 0, f) +
            biquadMagDb('lp', clamp(hf * (1 - innerLoss * 0.05), 3500, 20000), 0.75, 0, f) +
            biquadMagDb('pk', 65, 1.2, clamp((params.trackingForce ?? 2) * 0.35, 0, 2.5), f);
        } else {
          // DSD64IMDSimulator
          const rise = biquadMagDb('hp', clamp(params.imdPathHpf ?? 8000, 1000, 20000), 0.7071, 0, f);
          db = clamp((rise + 24) * 0.45 * clamp((params.amount ?? 50) / 100, 0, 1.5) + (clamp(params.ultrasonicLevel ?? -30, -80, 0) + 40) * 0.12 - 12, -30, 18);
        }
        const x = padL + t * pw, y = padT + (1 - (clamp(db, -dbRange, dbRange) + dbRange) / (2 * dbRange)) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (cursorT !== null) {
      const cx = padL + cursorT * pw;
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ph); ctx.stroke();
    }
  }, [type, params, cursorT]);

  const handlePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pw = Math.max(1, rect.width - 36);
    setCursorT(clamp((e.clientX - rect.left - 28) / pw, 0, 1));
  };

  let statusRight = type.toUpperCase();
  if (type === 'AutoLeveler') statusRight = `TGT ${(params.targetLufs ?? -18).toFixed(1)} LUFS · GATE ${(params.noiseGate ?? -50).toFixed(0)} dB`;
  else if (type === 'IRReverb') statusRight = `PRE ${(params.preDelay ?? 0).toFixed(0)}ms · WET ${(params.wetLevel ?? -6).toFixed(1)}dB`;
  else if (type === 'AMRadioSimulator' || type === 'FMRadioSimulator' || type === 'SWRadioSimulator' || type === 'TVAudioSimulator') {
    statusRight = `SIG ${(params.signal ?? 0).toFixed(0)} · IF ${(params.ifBandwidth ?? 0).toFixed(0)}kHz · TUNE ${(params.tuning ?? 0).toFixed(1)}`;
  } else if (type === 'HumRemover') {
    statusRight = `${(params.frequency ?? 60).toFixed(1)} Hz × ${(params.harmonics ?? 5).toFixed(0)}H`;
  } else if (type === 'PowerAmpSag') {
    statusRight = `SAG ${(params.sagSensitivity ?? 50).toFixed(0)}% · ${(params.monoblock ?? 0) >= 0.5 ? 'MONO' : 'SHARED'}`;
  } else if (type === 'MultibandTransient') {
    statusRight = `T ${(params.transientGain ?? 0).toFixed(1)} / S ${(params.sustainGain ?? 0).toFixed(1)} dB`;
  } else if (type === 'MultibandCompressor' || type === 'MultibandExpander') {
    statusRight = `TH ${(params.threshold ?? -24).toFixed(0)}dB · ${(params.ratio ?? 4).toFixed(1)}:1`;
  }

  return (
    <div className="flex flex-col gap-1 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center justify-between text-[10px] font-tnum px-0.5 text-[#636B78]">
        <span>{statusRight}</span>
        {cursorT !== null && <span className="text-[#4FA3C7]">{Math.round(cursorT * 100)}%</span>}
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
