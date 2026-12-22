import React, { useMemo, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';

interface FiveBandPeqGraphProps {
  params: Record<string, number>;
  locked?: boolean;
  onUpdateParam: (key: string, value: number) => void;
  language?: 'ja' | 'en';
  bandCount?: 5 | 15;
}

const MIN_FREQ = 10;
const MAX_FREQ = 40000;
const MIN_DB = -20;
const MAX_DB = 20;
const SAMPLE_RATE = 48000;
const DEFAULT_FREQS_5 = [100, 350, 1000, 3500, 10000];
const DEFAULT_FREQS_15 = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];
const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const LABEL_FREQS = new Set([20, 100, 500, 1000, 5000, 10000, 20000]);
const GRID_DBS = [-12, -6, 0, 6, 12];
const LOG_MIN = Math.log10(MIN_FREQ);
const LOG_SPAN = Math.log10(MAX_FREQ) - LOG_MIN;

function freqToPctX(freq: number): number {
  return clamp(((Math.log10(clamp(freq, MIN_FREQ, MAX_FREQ)) - LOG_MIN) / LOG_SPAN) * 100, 0, 100);
}

function pctXToFreq(pct: number): number {
  const f = Math.pow(10, LOG_MIN + clamp(pct / 100, 0, 1) * LOG_SPAN);
  return clamp(Math.round(f), 20, 20000);
}

function gainToPctY(gainDb: number): number {
  return ((MAX_DB - gainDb) / (MAX_DB - MIN_DB)) * 100;
}

function pctYToGain(pct: number): number {
  const g = MAX_DB - clamp(pct / 100, 0, 1) * (MAX_DB - MIN_DB);
  return clamp(Math.round(g * 10) / 10, MIN_DB, MAX_DB);
}

// Exact RBJ magnitude (dB) matching official five_band_peq.js at 96 kHz
function bandMagDb(
  typeIdx: number,
  bandFreq: number,
  bandGain: number,
  qParam: number,
  freq: number,
): number {
  const q = Math.max(0.1, qParam);
  const w0 = (2 * Math.PI * clamp(bandFreq, 10, SAMPLE_RATE * 0.495)) / SAMPLE_RATE;
  const w = (2 * Math.PI * freq) / SAMPLE_RATE;
  const cosw0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const A = Math.pow(10, bandGain / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (typeIdx === 3) {
    // Low Shelf (ls)
    const sA = Math.sqrt(Math.max(0, A));
    const tSAa = 2 * sA * alpha;
    b0 = A * ((A + 1) - (A - 1) * cosw0 + tSAa);
    b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
    b2 = A * ((A + 1) - (A - 1) * cosw0 - tSAa);
    a0 = (A + 1) + (A - 1) * cosw0 + tSAa;
    a1 = -2 * ((A - 1) + (A + 1) * cosw0);
    a2 = (A + 1) + (A - 1) * cosw0 - tSAa;
  } else if (typeIdx === 4) {
    // High Shelf (hs)
    const sA = Math.sqrt(Math.max(0, A));
    const tSAa = 2 * sA * alpha;
    b0 = A * ((A + 1) + (A - 1) * cosw0 + tSAa);
    b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
    b2 = A * ((A + 1) + (A - 1) * cosw0 - tSAa);
    a0 = (A + 1) - (A - 1) * cosw0 + tSAa;
    a1 = 2 * ((A - 1) - (A + 1) * cosw0);
    a2 = (A + 1) - (A - 1) * cosw0 - tSAa;
  } else if (typeIdx === 1) {
    // Low Pass (lp)
    b0 = (1 - cosw0) * 0.5; b1 = 1 - cosw0; b2 = b0;
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (typeIdx === 2) {
    // High Pass (hp)
    b0 = (1 + cosw0) * 0.5; b1 = -(1 + cosw0); b2 = b0;
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (typeIdx >= 5) {
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
    if (typeIdx === 5) { b0 = alpha; b1 = 0; b2 = -alpha; }
    else if (typeIdx === 6) { b0 = 1; b1 = a1; b2 = 1; }
    else return 0;
  } else {
    // Peaking (pk)
    if (Math.abs(bandGain) < 0.01) return 0;
    b0 = 1 + alpha * A; b1 = -2 * cosw0; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cosw0; a2 = 1 - alpha / A;
  }

  if (Math.abs(a0) > 1e-8) {
    const inv = 1 / a0;
    b0 *= inv; b1 *= inv; b2 *= inv; a1 *= inv; a2 *= inv;
  }
  const cW = Math.cos(w), sW = Math.sin(w);
  const c2W = 2 * cW * cW - 1, s2W = 2 * sW * cW;
  const numRe = b0 + b1 * cW + b2 * c2W;
  const numIm = -(b1 * sW + b2 * s2W);
  const denRe = 1 + a1 * cW + a2 * c2W;
  const denIm = -(a1 * sW + a2 * s2W);
  const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-12, magSq));
}

export const FiveBandPeqGraph: React.FC<FiveBandPeqGraphProps> = ({
  params,
  locked = false,
  onUpdateParam,
  language = 'ja',
  bandCount = 5,
}) => {
  const isEn = language === 'en';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragBand, setDragBand] = useState<number | null>(null);

  const bands = useMemo(() => {
    const defs = bandCount === 15 ? DEFAULT_FREQS_15 : DEFAULT_FREQS_5;
    return defs.map((defFreq, i) => ({
      index: i,
      enabled: (params[`enabledBands[${i}]`] ?? 1) >= 0.5,
      freq: params[`frequencies[${i}]`] ?? defFreq,
      gain: params[`gains[${i}]`] ?? 0,
      q: params[`qValues[${i}]`] ?? 1,
      typeIdx: Math.round(params[`filterTypes[${i}]`] ?? 0),
    }));
  }, [params, bandCount]);

  const svgPath = useMemo(() => {
    const n = 220;
    const w = 1000;
    const h = 400;
    let d = '';
    for (let i = 0; i <= n; i++) {
      const freq = MIN_FREQ * Math.pow(MAX_FREQ / MIN_FREQ, i / n);
      let totalDb = bandCount === 15 ? params.masterGain ?? 0 : 0;
      for (const b of bands) {
        if (!b.enabled) continue;
        totalDb += bandMagDb(b.typeIdx, b.freq, b.gain, b.q, freq);
      }
      const x = (freqToPctX(freq) / 100) * w;
      const y = clamp((gainToPctY(totalDb) / 100) * h, -20, h + 20);
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  }, [bands,bandCount,params.masterGain]);

  const moveBand = (bandIdx: number, clientX: number, clientY: number) => {
    if (locked || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xPct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const yPct = ((clientY - rect.top) / Math.max(1, rect.height)) * 100;
    onUpdateParam(`frequencies[${bandIdx}]`, pctXToFreq(xPct));
    onUpdateParam(`gains[${bandIdx}]`, pctYToGain(yPct));
  };

  return (
    <div className="flex flex-col gap-1 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center justify-between text-[10px] font-tnum px-0.5 text-[#636B78]">
        <span>{bandCount}-BAND PEQ · 10Hz–40kHz (96kHz)</span>
        {dragBand !== null ? (
          <span className="text-[#4FA3C7]">
            B{dragBand + 1} {bands[dragBand].freq >= 1000 ? `${(bands[dragBand].freq / 1000).toFixed(2)}k` : bands[dragBand].freq.toFixed(0)}Hz ·{' '}
            {bands[dragBand].gain >= 0 ? '+' : ''}
            {bands[dragBand].gain.toFixed(1)}dB
          </span>
        ) : (
          <span>{isEn ? 'Drag markers to adjust' : 'ドラッグで操作'}</span>
        )}
      </div>
      <div
        ref={containerRef}
        className="relative w-full h-[168px] overflow-hidden rounded-[2px] bg-[#0A0C0F] touch-none select-none"
        onPointerMove={(e) => {
          if (dragBand !== null) moveBand(dragBand, e.clientX, e.clientY);
        }}
        onPointerUp={() => setDragBand(null)}
        onPointerCancel={() => setDragBand(null)}
        onPointerLeave={() => setDragBand(null)}
      >
        <svg viewBox="0 0 1000 400" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
          {GRID_FREQS.map((f) => {
            const x = freqToPctX(f) * 10;
            return <line key={f} x1={x} y1={0} x2={x} y2={400} stroke="#1E232B" strokeWidth={1.5} />;
          })}
          {GRID_DBS.map((db) => {
            const y = gainToPctY(db) * 4;
            return (
              <line
                key={db}
                x1={0}
                y1={y}
                x2={1000}
                y2={y}
                stroke={db === 0 ? '#2A303B' : '#1E232B'}
                strokeWidth={db === 0 ? 2 : 1.5}
              />
            );
          })}
          <path d={svgPath} fill="none" stroke="#4FA3C7" strokeWidth={4.5} strokeLinejoin="round" />
        </svg>

        {/* Axis labels */}
        {GRID_DBS.map((db) => (
          <span
            key={db}
            style={{ top: `${gainToPctY(db)}%` }}
            className="pointer-events-none absolute left-1 -translate-y-1/2 text-[8px] font-tnum text-[#636B78]"
          >
            {db > 0 ? `+${db}` : db}
          </span>
        ))}
        {GRID_FREQS.filter((f) => LABEL_FREQS.has(f)).map((f) => (
          <span
            key={f}
            style={{ left: `${freqToPctX(f)}%` }}
            className="pointer-events-none absolute bottom-0.5 -translate-x-1/2 text-[8px] font-tnum text-[#636B78]"
          >
            {f >= 1000 ? `${f / 1000}k` : f}
          </span>
        ))}

        {/* Draggable official band markers */}
        {bands.map((b) => {
          const x = freqToPctX(b.freq);
          const y = clamp(gainToPctY(b.gain), 4, 96);
          const isActive = dragBand === b.index;
          const label = b.freq >= 1000 ? `${(b.freq / 1000).toFixed(1)}k` : `${b.freq.toFixed(0)}`;
          return (
            <button
              key={b.index}
              type="button"
              disabled={locked}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture?.(e.pointerId);
                setDragBand(b.index);
              }}
              style={{ left: `${x}%`, top: `${y}%` }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full border text-[9px] font-tnum flex items-center justify-center transition-transform ${
                !b.enabled
                  ? 'border-[#333A46] bg-[#16191E]/70 text-[#636B78]'
                  : isActive
                    ? 'border-[#C99E52] bg-[#C99E52] text-[#0D0F12] scale-110'
                    : 'border-[#4FA3C7] bg-[#102029]/90 text-[#F2F4F7]'
              }`}
              title={`Band ${b.index + 1}: ${label}Hz ${b.gain.toFixed(1)}dB`}
            >
              {b.index + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
};
