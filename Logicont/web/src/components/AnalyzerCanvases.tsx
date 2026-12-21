import React, { useEffect, useRef, useState } from 'react';
import { dspEngine } from '../audio/dspEngine';
import { clamp } from '../audio/biquadMath';
import { getNativeAnalyzerSnapshot } from '../bridge/hostBridge';

function pullStereoScopeData(
  moduleId: string,
  outL: Float32Array<ArrayBuffer>,
  outR: Float32Array<ArrayBuffer>,
): number | null {
  if (dspEngine.getStereoScopeData(moduleId, outL, outR)) {
    return dspEngine.getSampleRate();
  }
  const snap = getNativeAnalyzerSnapshot();
  if (!snap || snap.l.length === 0 || snap.r.length === 0) return null;
  const n = Math.min(outL.length, snap.l.length, snap.r.length);
  for (let i = 0; i < n; i++) {
    outL[i] = snap.l[i] ?? 0;
    outR[i] = snap.r[i] ?? 0;
  }
  for (let i = n; i < outL.length; i++) {
    outL[i] = 0;
    outR[i] = 0;
  }
  return snap.sr > 0 ? snap.sr : 48000;
}

interface SpectrumPullResult {
  sr: number;
  isLogBands: boolean;
  source: 'web' | 'native';
}

function pullSpectrumComparisonData(
  moduleId: string,
  beforeDb: Float32Array<ArrayBuffer>,
  afterDb: Float32Array<ArrayBuffer>,
  smoothing: number,
): SpectrumPullResult | null {
  if (dspEngine.getModuleSpectrumComparison(moduleId, beforeDb, afterDb, smoothing)) {
    return { sr: dspEngine.getSampleRate(), isLogBands: false, source: 'web' };
  }
  const snap = getNativeAnalyzerSnapshot();
  if (!snap || !Array.isArray(snap.post) || snap.post.length === 0) return null;
  const preArr = Array.isArray(snap.pre) && snap.pre.length > 0 ? snap.pre : snap.post;
  const len = beforeDb.length;
  const postN = snap.post.length;
  const preN = preArr.length;
  const alpha = clamp(smoothing, 0, 0.95);
  // Native AudioCaptureDspService outputs 64 log-spaced bands (20 Hz .. min(20 kHz, 0.45*sr))
  for (let i = 0; i < len; i++) {
    const t = i / (len - 1);
    const pPos = t * (postN - 1);
    const p0 = Math.floor(pPos);
    const p1 = Math.min(postN - 1, p0 + 1);
    const pf = pPos - p0;
    const pv0 = Number.isFinite(snap.post[p0]) ? snap.post[p0] : -144;
    const pv1 = Number.isFinite(snap.post[p1]) ? snap.post[p1] : -144;
    const pVal = pv0 + (pv1 - pv0) * pf;

    const bPos = t * (preN - 1);
    const b0 = Math.floor(bPos);
    const b1 = Math.min(preN - 1, b0 + 1);
    const bf = bPos - b0;
    const bv0 = Number.isFinite(preArr[b0]) ? preArr[b0] : -144;
    const bv1 = Number.isFinite(preArr[b1]) ? preArr[b1] : -144;
    const bVal = bv0 + (bv1 - bv0) * bf;

    afterDb[i] = afterDb[i] === 0 ? pVal : afterDb[i] * alpha + pVal * (1 - alpha);
    beforeDb[i] = beforeDb[i] === 0 ? bVal : beforeDb[i] * alpha + bVal * (1 - alpha);
  }
  return { sr: snap.sr > 0 ? snap.sr : 48000, isLogBands: true, source: 'native' };
}


// ============================================================================
// 1. Stereo Meter — Lissajous / Goniometer Vectorscope + L/R Balance & Corr
// ============================================================================

interface StereoGoniometerCanvasProps {
  moduleId: string;
  active: boolean;
  scalePct: number;
  persistencePct: number;
}

export const StereoGoniometerCanvas: React.FC<StereoGoniometerCanvasProps> = ({
  moduleId,
  active,
  scalePct,
  persistencePct,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const readoutRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufL = new Float32Array(new ArrayBuffer(1024 * 4));
    const bufR = new Float32Array(new ArrayBuffer(1024 * 4));

    const renderGrid = (w: number, h: number) => {
      const cx = w * 0.5;
      const cy = h * 0.5;
      const radius = Math.min(w, h) * 0.42;

      ctx.strokeStyle = '#232730';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
      ctx.stroke();

      // M / S vertical & horizontal axes
      ctx.strokeStyle = '#1E232B';
      ctx.beginPath();
      ctx.moveTo(cx, cy - radius);
      ctx.lineTo(cx, cy + radius);
      ctx.moveTo(cx - radius, cy);
      ctx.lineTo(cx + radius, cy);
      ctx.stroke();

      // L (+45 deg left) and R (+45 deg right) axes
      const diag = radius * Math.SQRT1_2;
      ctx.strokeStyle = '#2A303B';
      ctx.beginPath();
      ctx.moveTo(cx - diag, cy - diag);
      ctx.lineTo(cx + diag, cy + diag);
      ctx.moveTo(cx + diag, cy - diag);
      ctx.lineTo(cx - diag, cy + diag);
      ctx.stroke();

      ctx.fillStyle = '#636B78';
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('M', cx, cy - radius - 4);
      ctx.fillText('L', cx - diag - 7, cy - diag + 2);
      ctx.fillText('R', cx + diag + 7, cy - diag + 2);
      ctx.fillText('+S', cx + radius + 10, cy + 3);
      ctx.fillText('-S', cx - radius - 10, cy + 3);
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(180, Math.floor(rect.width));
      const h = Math.max(140, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#0D0F12';
      ctx.fillRect(0, 0, w, h);
      renderGrid(w, h);
      return { w, h };
    };

    let dims = resize();
    let raf = 0;
    let smoothCorr = 1.0;
    let smoothBal = 0.0;

    const fadeAlpha = clamp(1.0 - (persistencePct / 100) * 0.88, 0.08, 0.85);
    const gainScale = clamp(scalePct / 100, 0.5, 3.0);

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (Math.abs(rect.width - dims.w) > 2 || Math.abs(rect.height - dims.h) > 2) {
        dims = resize();
      }
      const { w, h } = dims;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const radius = Math.min(w, h) * 0.42;

      // Persistence phosphor decay
      ctx.fillStyle = `rgba(13, 15, 18, ${active ? fadeAlpha : 0.45})`;
      ctx.fillRect(0, 0, w, h);
      renderGrid(w, h);

      if (active && pullStereoScopeData(moduleId, bufL, bufR) !== null) {
        let sumLL = 0;
        let sumRR = 0;
        let sumLR = 0;

        ctx.strokeStyle = 'rgba(79, 163, 199, 0.82)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();

        // Standard Goniometer rotation:
        // X = (R - L) / sqrt(2) (right positive), Y = -(L + R) / sqrt(2) (up positive for mono M)
        const invSqrt2 = Math.SQRT1_2;
        const step = 2;
        for (let i = 0; i < bufL.length; i += step) {
          const l = bufL[i];
          const r = bufR[i];
          sumLL += l * l;
          sumRR += r * r;
          sumLR += l * r;

          const xNorm = clamp((r - l) * invSqrt2 * gainScale, -1.05, 1.05);
          const yNorm = clamp((l + r) * invSqrt2 * gainScale, -1.05, 1.05);
          const px = cx + xNorm * radius;
          const py = cy - yNorm * radius;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        const denom = Math.sqrt(sumLL * sumRR);
        const corr = denom > 1e-10 ? clamp(sumLR / denom, -1, 1) : 1.0;
        const energySum = sumLL + sumRR;
        const bal = energySum > 1e-10 ? clamp((sumRR - sumLL) / energySum, -1, 1) : 0;
        smoothCorr += (corr - smoothCorr) * 0.22;
        smoothBal += (bal - smoothBal) * 0.22;

        if (readoutRef.current) {
          const balLabel =
            Math.abs(smoothBal) < 0.02
              ? 'C'
              : smoothBal < 0
              ? `L${Math.round(Math.abs(smoothBal) * 100)}`
              : `R${Math.round(smoothBal * 100)}`;
          readoutRef.current.textContent = `CORR ${smoothCorr >= 0 ? '+' : ''}${smoothCorr.toFixed(2)} · BAL ${balLabel}`;
        }
      } else if (readoutRef.current) {
        readoutRef.current.textContent = 'CORR --- · BAL C';
      }

      if (active) {
        raf = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [moduleId, active, scalePct, persistencePct]);

  return (
    <div className="flex flex-col gap-1.5 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
      <div className="flex items-center justify-between text-[11px] font-tnum">
        <span className="text-[#636B78]">GONIOMETER (M/S · L/R)</span>
        <span ref={readoutRef} className="text-[#4FA3C7]">
          CORR --- · BAL C
        </span>
      </div>
      <canvas ref={canvasRef} className="w-full h-[156px] block rounded-[3px]" />
    </div>
  );
};

// ============================================================================
// 2. Oscilloscope — Rising Zero-Crossing Triggered Dual-Channel L/R Scope
// ============================================================================

interface OscilloscopeCanvasProps {
  moduleId: string;
  active: boolean;
  timebaseMs: number;
  vScalePct: number;
  triggerMode?: number;
  triggerLevel?: number;
  triggerEdge?: number;
  verticalOffset?: number;
}

export const OscilloscopeCanvas: React.FC<OscilloscopeCanvasProps> = ({
  moduleId,
  active,
  timebaseMs,
  vScalePct,
  triggerMode = 0,
  triggerLevel = 0,
  triggerEdge = 0,
  verticalOffset = 0,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [frozen, setFrozen] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufL = new Float32Array(new ArrayBuffer(2048 * 4));
    const bufR = new Float32Array(new ArrayBuffer(2048 * 4));

    const drawGrid = (w: number, h: number) => {
      ctx.fillStyle = '#0D0F12';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = '#1E232B';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (h * i) / 4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let i = 1; i < 8; i++) {
        const x = (w * i) / 8;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      // Zero line
      ctx.strokeStyle = '#2B313C';
      ctx.beginPath();
      ctx.moveTo(0, h * 0.5);
      ctx.lineTo(w, h * 0.5);
      ctx.stroke();
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(180, Math.floor(rect.width));
      const h = Math.max(120, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    let dims = resize();
    let raf = 0;

    const draw = () => {
      if (frozen) return;
      const rect = canvas.getBoundingClientRect();
      if (Math.abs(rect.width - dims.w) > 2 || Math.abs(rect.height - dims.h) > 2) {
        dims = resize();
      }
      const { w, h } = dims;
      drawGrid(w, h);

      const scopeSr = active ? pullStereoScopeData(moduleId, bufL, bufR) : null;
      if (scopeSr !== null) {
        const sr = scopeSr;
        const windowSamples = clamp(Math.round((timebaseMs / 1000) * sr), 64, bufL.length - 64);
        const searchEnd = Math.min(bufL.length - windowSamples - 1, Math.floor(bufL.length * 0.5));

        // Official EffeTune triggerMode (0=Auto/Rising, 1=Normal, 2=Free) & triggerEdge (0=Rising, 1=Falling)
        let triggerIdx = 0;
        if (triggerMode !== 2) {
          const lvl = clamp(triggerLevel, -1, 1);
          for (let i = 1; i < searchEnd; i++) {
            const hit = triggerEdge === 1
              ? (bufL[i - 1] >= lvl + 0.002 && bufL[i] < lvl - 0.002)
              : (bufL[i - 1] <= lvl - 0.002 && bufL[i] > lvl + 0.002);
            if (hit) { triggerIdx = i; break; }
          }
        }

        const gain = clamp(vScalePct / 100, 0.5, 4.0);
        const halfH = h * 0.45;
        const midY = h * (0.5 - clamp(verticalOffset, -1, 1) * 0.4);

        const plotTrace = (buf: Float32Array, color: string) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          for (let x = 0; x < w; x++) {
            const idx = triggerIdx + Math.floor((x / (w - 1)) * (windowSamples - 1));
            const s = clamp(buf[idx] * gain, -1.05, 1.05);
            const y = midY - s * halfH;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };

        plotTrace(bufR, 'rgba(201, 158, 82, 0.72)');
        plotTrace(bufL, '#4FA3C7');
      }

      if (active && !frozen) {
        raf = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [moduleId, active, timebaseMs, vScalePct, triggerMode, triggerLevel, triggerEdge, verticalOffset, frozen]);

  return (
    <div className="flex flex-col gap-1.5 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
      <div className="flex items-center justify-between text-[11px] font-tnum">
        <div className="flex items-center gap-2">
          <span className="text-[#636B78]">OSCILLOSCOPE</span>
          <span className="text-[#4FA3C7]">L</span>
          <span className="text-[#C99E52]">R</span>
        </div>
        <button
          type="button"
          onClick={() => setFrozen((v) => !v)}
          className={`h-5 px-2 rounded-[3px] border text-[10px] transition-colors ${
            frozen
              ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
              : 'bg-[#16191E] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
          }`}
        >
          {frozen ? 'FROZEN' : 'FREEZE'}
        </button>
      </div>
      <canvas ref={canvasRef} className="w-full h-[132px] block rounded-[3px]" />
    </div>
  );
};

// ============================================================================
// 3. Spectrum Analyzer — Official EffeTune Log-Frequency FFT + Peak Hold
// ============================================================================

interface SpectrumAnalyzerCanvasProps {
  moduleId: string;
  active: boolean;
  smoothingPct: number;
  showBefore: boolean;
  peakHold: boolean;
  dBRange?: number;
  points?: number;
}

const SPEC_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const SPEC_LABEL_FREQS = new Set([20, 50, 100, 500, 1000, 5000, 10000, 20000]);
const SPEC_MIN_HZ = 20;
const SPEC_MAX_HZ = 20000;
const SPEC_MAX_DB = 0;

export const SpectrumAnalyzerCanvas: React.FC<SpectrumAnalyzerCanvasProps> = ({
  moduleId,
  active,
  smoothingPct,
  showBefore,
  peakHold,
  dBRange = -96,
  points = 12,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  const peakHoldRef = useRef<Float32Array>(new Float32Array(2048).fill(-144));
  const minDb = clamp(dBRange, -144, -48);

  const handleResetPeak = () => {
    peakHoldRef.current.fill(-144);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const beforeDb = new Float32Array(new ArrayBuffer(2048 * 4));
    const afterDb = new Float32Array(new ArrayBuffer(2048 * 4));
    const padL = 28;
    const padB = 14;
    const padT = 4;

    const logMin = Math.log10(SPEC_MIN_HZ);
    const logSpan = Math.log10(SPEC_MAX_HZ) - logMin;

    const freqToX = (hz: number, w: number) =>
      padL + ((Math.log10(clamp(hz, SPEC_MIN_HZ, SPEC_MAX_HZ)) - logMin) / logSpan) * (w - padL - 2);

    const dbToY = (db: number, h: number) => {
      const norm = (clamp(db, minDb, SPEC_MAX_DB) - minDb) / (SPEC_MAX_DB - minDb);
      return padT + (1 - norm) * (h - padB - padT);
    };

    const drawGrid = (w: number, h: number) => {
      ctx.fillStyle = '#0D0F12';
      ctx.fillRect(0, 0, w, h);

      const step = minDb <= -120 ? 24 : minDb <= -72 ? 16 : 12;
      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.lineWidth = 1;

      for (let db = 0; db >= minDb; db -= step) {
        const y = dbToY(db, h);
        ctx.strokeStyle = db === 0 ? '#2A303B' : '#1E232B';
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - 2, y);
        ctx.stroke();
        ctx.fillStyle = '#636B78';
        ctx.textAlign = 'right';
        ctx.fillText(`${db}`, padL - 4, y + 3);
      }

      for (const f of SPEC_FREQS) {
        const x = freqToX(f, w);
        ctx.strokeStyle = '#1E232B';
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, h - padB);
        ctx.stroke();
        if (SPEC_LABEL_FREQS.has(f)) {
          ctx.fillStyle = '#636B78';
          ctx.textAlign = f === 20 ? 'left' : f === 20000 ? 'right' : 'center';
          ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x, h - 3);
        }
      }
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(150, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    let dims = resize();
    let raf = 0;

    const plotCurve = (
      bins: Float32Array,
      w: number,
      h: number,
      sr: number,
      isLogBands: boolean,
      strokeColor: string,
      useGradientFill: boolean,
      lineWidth = 1.4,
    ) => {
      const plotW = w - padL - 2;
      const nyquist = sr * 0.5;
      const maxNativeHz = Math.min(SPEC_MAX_HZ, sr * 0.45);
      const nativeLogSpan = Math.max(0.01, Math.log10(maxNativeHz) - logMin);
      const binCount = bins.length;
      const cols = Math.min(plotW, 280);

      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const t = c / cols;
        const hz = Math.pow(10, logMin + t * logSpan);
        const fBin = isLogBands
          ? ((Math.log10(clamp(hz, SPEC_MIN_HZ, maxNativeHz)) - logMin) / nativeLogSpan) * (binCount - 1)
          : (hz / nyquist) * (binCount - 1);
        const idx0 = clamp(Math.floor(fBin), 0, binCount - 2);
        const frac = clamp(fBin - idx0, 0, 1);
        const v0 = Number.isFinite(bins[idx0]) ? bins[idx0] : minDb;
        const v1 = Number.isFinite(bins[idx0 + 1]) ? bins[idx0 + 1] : minDb;
        const db = v0 + (v1 - v0) * frac;
        const x = padL + t * plotW;
        const y = dbToY(db, h);
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.stroke();

      if (useGradientFill) {
        ctx.lineTo(padL + plotW, h - padB);
        ctx.lineTo(padL, h - padB);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
        grad.addColorStop(0, 'rgba(79, 163, 199, 0.34)');
        grad.addColorStop(0.55, 'rgba(79, 163, 199, 0.14)');
        grad.addColorStop(1, 'rgba(79, 163, 199, 0.02)');
        ctx.fillStyle = grad;
        ctx.fill();
      }
    };

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (Math.abs(rect.width - dims.w) > 2 || Math.abs(rect.height - dims.h) > 2) {
        dims = resize();
      }
      const { w, h } = dims;
      drawGrid(w, h);

      const pulled = active
        ? pullSpectrumComparisonData(
            moduleId,
            beforeDb,
            afterDb,
            clamp(smoothingPct / 100, 0, 0.95),
          )
        : null;
      if (pulled !== null) {
        if (badgeRef.current) {
          badgeRef.current.textContent = pulled.source === 'native' ? 'CAPTURE LIVE' : 'WEB AUDIO';
          badgeRef.current.className =
            pulled.source === 'native' ? 'text-[#5EC28A]' : 'text-[#4FA3C7]';
        }
        const peakArr = peakHoldRef.current;
        for (let i = 0; i < afterDb.length; i++) {
          const v = Number.isFinite(afterDb[i]) ? afterDb[i] : -144;
          if (v > peakArr[i]) peakArr[i] = v;
          else peakArr[i] = Math.max(-144, peakArr[i] - 0.16);
        }

        if (showBefore) {
          plotCurve(beforeDb, w, h, pulled.sr, pulled.isLogBands, 'rgba(201, 158, 82, 0.78)', false, 1.15);
        }
        plotCurve(afterDb, w, h, pulled.sr, pulled.isLogBands, '#4FA3C7', true, 1.6);
        if (peakHold) {
          plotCurve(peakArr, w, h, pulled.sr, pulled.isLogBands, 'rgba(242, 244, 247, 0.55)', false, 1.0);
        }
      } else if (badgeRef.current) {
        badgeRef.current.textContent = 'IDLE';
        badgeRef.current.className = 'text-[#636B78]';
      }

      if (active) {
        raf = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [moduleId, active, smoothingPct, showBefore, peakHold, minDb]);

  return (
    <div className="flex flex-col gap-1.5 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
      <div className="flex items-center justify-between text-[10px] font-tnum">
        <div className="flex items-center gap-2">
          <span className="text-[#9BA3B0]">SPECTRUM {1 << clamp(Math.round(points), 8, 14)}pt · {minDb}dB</span>
          <span ref={badgeRef} className="text-[#636B78]">IDLE</span>
        </div>
        {peakHold && (
          <button
            type="button"
            onClick={handleResetPeak}
            className="h-5 px-2 rounded-[3px] bg-[#16191E] border border-[#232730] text-[10px] text-[#A1A8B3] hover:text-[#F2F4F7] transition-colors"
          >
            CLR PEAK
          </button>
        )}
      </div>
      <canvas ref={canvasRef} className="w-full h-[160px] block rounded-[3px]" />
    </div>
  );
};
