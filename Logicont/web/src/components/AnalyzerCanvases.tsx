import React, { useEffect, useRef, useState } from 'react';
import { dspEngine } from '../audio/dspEngine';
import { clamp } from '../audio/biquadMath';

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

      if (active && dspEngine.getStereoScopeData(moduleId, bufL, bufR)) {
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
}

export const OscilloscopeCanvas: React.FC<OscilloscopeCanvasProps> = ({
  moduleId,
  active,
  timebaseMs,
  vScalePct,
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

      if (active && dspEngine.getStereoScopeData(moduleId, bufL, bufR)) {
        const sr = dspEngine.getSampleRate();
        const windowSamples = clamp(Math.round((timebaseMs / 1000) * sr), 64, bufL.length - 64);
        const searchEnd = Math.min(bufL.length - windowSamples - 1, Math.floor(bufL.length * 0.5));

        // Rising zero-crossing trigger with small hysteresis
        let triggerIdx = 0;
        for (let i = 1; i < searchEnd; i++) {
          if (bufL[i - 1] <= -0.002 && bufL[i] > 0.002) {
            triggerIdx = i;
            break;
          }
        }

        const gain = clamp(vScalePct / 100, 0.5, 4.0);
        const halfH = h * 0.45;
        const midY = h * 0.5;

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
  }, [moduleId, active, timebaseMs, vScalePct, frozen]);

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
// 3. Spectrum Analyzer — Log-Frequency Before/After FFT + Peak Hold
// ============================================================================

interface SpectrumAnalyzerCanvasProps {
  moduleId: string;
  active: boolean;
  smoothingPct: number;
  showBefore: boolean;
  peakHold: boolean;
}

const SPEC_FREQS = [30, 60, 100, 250, 500, 1000, 2500, 5000, 10000, 16000];
const SPEC_MIN_HZ = 20;
const SPEC_MAX_HZ = 20000;
const SPEC_MIN_DB = -90;
const SPEC_MAX_DB = 0;

export const SpectrumAnalyzerCanvas: React.FC<SpectrumAnalyzerCanvasProps> = ({
  moduleId,
  active,
  smoothingPct,
  showBefore,
  peakHold,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peakHoldRef = useRef<Float32Array>(new Float32Array(2048).fill(-100));

  const handleResetPeak = () => {
    peakHoldRef.current.fill(-100);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const beforeDb = new Float32Array(new ArrayBuffer(2048 * 4));
    const afterDb = new Float32Array(new ArrayBuffer(2048 * 4));

    const logMin = Math.log10(SPEC_MIN_HZ);
    const logSpan = Math.log10(SPEC_MAX_HZ) - logMin;

    const freqToX = (hz: number, w: number) =>
      ((Math.log10(clamp(hz, SPEC_MIN_HZ, SPEC_MAX_HZ)) - logMin) / logSpan) * w;

    const dbToY = (db: number, h: number) => {
      const norm = (clamp(db, SPEC_MIN_DB, SPEC_MAX_DB) - SPEC_MIN_DB) / (SPEC_MAX_DB - SPEC_MIN_DB);
      return (1 - norm) * (h - 14) + 2;
    };

    const drawGrid = (w: number, h: number) => {
      ctx.fillStyle = '#0D0F12';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = '#1E232B';
      ctx.lineWidth = 1;
      for (const db of [-15, -30, -45, -60, -75]) {
        const y = dbToY(db, h);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.fillStyle = '#636B78';
      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      for (const f of SPEC_FREQS) {
        const x = freqToX(f, w);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h - 13);
        ctx.stroke();
        const label = f >= 1000 ? `${f / 1000}k` : String(f);
        ctx.fillText(label, x, h - 3);
      }
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(180, Math.floor(rect.width));
      const h = Math.max(130, Math.floor(rect.height));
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
      strokeColor: string,
      fillColor: string | null,
      lineWidth = 1.25
    ) => {
      const nyquist = sr * 0.5;
      const binCount = bins.length;
      const cols = Math.min(w, 260);
      ctx.beginPath();
      for (let c = 0; c <= cols; c++) {
        const t = c / cols;
        const hz = Math.pow(10, logMin + t * logSpan);
        const fBin = (hz / nyquist) * (binCount - 1);
        const idx0 = clamp(Math.floor(fBin), 1, binCount - 2);
        const frac = fBin - idx0;
        const v0 = Number.isFinite(bins[idx0]) ? bins[idx0] : SPEC_MIN_DB;
        const v1 = Number.isFinite(bins[idx0 + 1]) ? bins[idx0 + 1] : SPEC_MIN_DB;
        const db = v0 + (v1 - v0) * clamp(frac, 0, 1);
        const x = t * w;
        const y = dbToY(db, h);
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.stroke();

      if (fillColor) {
        ctx.lineTo(w, h - 13);
        ctx.lineTo(0, h - 13);
        ctx.closePath();
        ctx.fillStyle = fillColor;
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

      if (
        active &&
        dspEngine.getModuleSpectrumComparison(
          moduleId,
          beforeDb,
          afterDb,
          clamp(smoothingPct / 100, 0, 0.95)
        )
      ) {
        const sr = dspEngine.getSampleRate();
        const peakArr = peakHoldRef.current;
        for (let i = 0; i < afterDb.length; i++) {
          const v = Number.isFinite(afterDb[i]) ? afterDb[i] : -100;
          if (v > peakArr[i]) {
            peakArr[i] = v;
          } else {
            peakArr[i] = Math.max(-100, peakArr[i] - 0.12);
          }
        }

        if (showBefore) {
          plotCurve(beforeDb, w, h, sr, 'rgba(201, 158, 82, 0.72)', null, 1.15);
        }
        plotCurve(afterDb, w, h, sr, '#4FA3C7', 'rgba(79, 163, 199, 0.16)', 1.35);
        if (peakHold) {
          plotCurve(peakArr, w, h, sr, 'rgba(242, 244, 247, 0.42)', null, 1.0);
        }
      }

      if (active) {
        raf = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [moduleId, active, smoothingPct, showBefore, peakHold]);

  return (
    <div className="flex flex-col gap-1.5 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
      <div className="flex items-center justify-between text-[11px] font-tnum">
        <div className="flex items-center gap-2">
          <span className="text-[#636B78]">SPECTRUM FFT</span>
          <span className="text-[#4FA3C7]">After</span>
          {showBefore && <span className="text-[#C99E52]">Before</span>}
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
      <canvas ref={canvasRef} className="w-full h-[144px] block rounded-[3px]" />
    </div>
  );
};
