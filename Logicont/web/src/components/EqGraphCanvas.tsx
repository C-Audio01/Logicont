import React, { useEffect, useRef, useCallback } from 'react';
import type { ChannelMode, EqBand, EqFirTapCount, EqPhaseMode } from '../types/dsp';
import {
  biquadBandMagnitudeDb,
  clamp,
  computeTotalResponseDb,
  dbToY,
  filterTypeUsesGain,
  formatDb,
  formatFreq,
  freqToX,
  generateLogFrequencies,
  normalizeEqFilterType,
  yToDb,
} from '../audio/biquadMath';
import { dspEngine } from '../audio/dspEngine';

interface EqGraphCanvasProps {
  language?: 'ja' | 'en';
  bands: EqBand[];
  oppositeBands: EqBand[] | null;
  chMode: ChannelMode;
  phaseMode: EqPhaseMode;
  tapCount: EqFirTapCount;
  preGainDb: number;
  oppositePreGainDb?: number;
  selectedBandIndex: number;
  sampleRateHz: number;
  isMonitoring: boolean;
  onSelectBand: (index: number) => void;
}

const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const LABEL_FREQS: { freq: number; text: string }[] = [
  { freq: 20, text: '20' },
  { freq: 50, text: '50' },
  { freq: 100, text: '100' },
  { freq: 500, text: '500' },
  { freq: 1000, text: '1k' },
  { freq: 5000, text: '5k' },
  { freq: 20000, text: '20k' },
];
const GRID_DBS = [-12, -6, 0, 6, 12];
const LOG_FREQS = generateLogFrequencies(160);

function getBandNodeDb(band: EqBand, preGainDb: number, sampleRateHz: number, minDb: number, maxDb: number): number {
  const type = normalizeEqFilterType(band.type);
  if (filterTypeUsesGain(type)) {
    return clamp(preGainDb + band.gainDb, minDb, maxDb);
  }
  const mag = biquadBandMagnitudeDb(band.freqHz, { ...band, enabled: true }, sampleRateHz);
  return clamp(preGainDb + mag, minDb, maxDb);
}

export const EqGraphCanvas: React.FC<EqGraphCanvasProps> = ({
  bands,
  oppositeBands,
  chMode,
  language = 'ja',
  phaseMode,
  tapCount,
  preGainDb,
  oppositePreGainDb,
  selectedBandIndex,
  sampleRateHz,
  isMonitoring,
  onSelectBand,
}) => {
  const isEn = language === 'en';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const spectrumBufRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(512)));

  const getPlotRect = useCallback((width: number, height: number) => {
    const padLeft = 30;
    const padRight = 12;
    const padTop = 14;
    const padBottom = 22;
    return {
      x0: padLeft,
      y0: padTop,
      w: Math.max(40, width - padLeft - padRight),
      h: Math.max(40, height - padTop - padBottom),
    };
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.width / dpr;
    const height = canvas.height / dpr;
    if (width <= 0 || height <= 0) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Well background (#0D0F12)
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, width, height);

    const { x0, y0, w, h } = getPlotRect(width, height);

    // Optional live FFT spectrum behind grid/curve when monitoring
    if (isMonitoring && dspEngine.getSpectrumData(spectrumBufRef.current)) {
      const bins = spectrumBufRef.current;
      const nyquist = dspEngine.getSampleRate() / 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + h);
      for (let i = 0; i < LOG_FREQS.length; i++) {
        const f = LOG_FREQS[i];
        const binIdx = clamp(Math.round((f / nyquist) * bins.length), 0, bins.length - 1);
        const mag = bins[binIdx] / 255;
        const x = freqToX(f, x0, w);
        const y = y0 + h - mag * h * 0.85;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(x0 + w, y0 + h);
      ctx.closePath();
      ctx.fillStyle = 'rgba(79, 163, 199, 0.05)';
      ctx.fill();
    }

    const maxAbsVal = Math.max(
      12,
      Math.abs(preGainDb),
      ...bands
        .filter((b) => b.enabled !== false && filterTypeUsesGain(b.type))
        .map((b) => Math.abs(preGainDb + b.gainDb))
    );
    const dbRange = maxAbsVal > 12.1 ? 20 : 12;
    const minDb = -dbRange;
    const maxDb = dbRange;
    const gridDbs = dbRange === 20 ? [-20, -10, 0, 10, 20] : GRID_DBS;

    // Horizontal dB gridlines
    ctx.lineWidth = 1;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const db of gridDbs) {
      const y = Math.round(dbToY(db, y0, h, minDb, maxDb)) + 0.5;
      ctx.strokeStyle = db === 0 ? '#323846' : '#1E222A';
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x0 + w, y);
      ctx.stroke();

      ctx.fillStyle = '#636B78';
      const label = db > 0 ? `+${db}` : `${db}`;
      ctx.fillText(label, x0 - 6, y);
    }

    // Vertical log10 frequency gridlines
    for (const f of GRID_FREQS) {
      const x = Math.round(freqToX(f, x0, w)) + 0.5;
      ctx.strokeStyle = '#1E222A';
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y0 + h);
      ctx.stroke();
    }

    // Thinned frequency labels
    ctx.fillStyle = '#636B78';
    ctx.textBaseline = 'top';
    for (const item of LABEL_FREQS) {
      const x = freqToX(item.freq, x0, w);
      ctx.textAlign = item.freq === 20 ? 'left' : item.freq === 20000 ? 'right' : 'center';
      ctx.fillText(item.text, x, y0 + h + 6);
    }

    // Clip plot area for curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, w, h);
    ctx.clip();

    // Dashed Pre-Gain reference line (Amber at 35% alpha)
    const preY = Math.round(dbToY(preGainDb, y0, h, minDb, maxDb)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(201, 158, 82, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, preY);
    ctx.lineTo(x0 + w, preY);
    ctx.stroke();
    ctx.restore();

    // Selected individual band trace (subtle reference)
    const selBand = bands[selectedBandIndex];
    if (
      selBand &&
      selBand.enabled !== false &&
      (!filterTypeUsesGain(selBand.type) || Math.abs(selBand.gainDb) >= 0.05)
    ) {
      ctx.save();
      ctx.strokeStyle = 'rgba(79, 163, 199, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < LOG_FREQS.length; i++) {
        const f = LOG_FREQS[i];
        const db = preGainDb + biquadBandMagnitudeDb(f, selBand, sampleRateHz);
        const x = freqToX(f, x0, w);
        const y = dbToY(clamp(db, minDb - 8, maxDb + 8), y0, h, minDb, maxDb);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Color-code L (cyan) vs R (amber) clearly when split L/R EQ is active
    const isSplit = Boolean(oppositeBands);
    const activeColor = isSplit && chMode === 'R' ? '#E5A94C' : '#4FA3C7';
    const activeFill = isSplit && chMode === 'R' ? 'rgba(229, 169, 76, 0.08)' : 'rgba(79, 163, 199, 0.08)';
    const activeHalo = isSplit && chMode === 'R' ? 'rgba(229, 169, 76, 0.22)' : 'rgba(79, 163, 199, 0.20)';
    const oppositeColor = chMode === 'R' ? '#4FA3C7' : '#E5A94C';

    // Opposite channel dashed line when oppositeBands differs
    if (oppositeBands) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = oppositeColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const oppPre = oppositePreGainDb ?? preGainDb;
      for (let i = 0; i < LOG_FREQS.length; i++) {
        const f = LOG_FREQS[i];
        const db = computeTotalResponseDb(f, oppPre, oppositeBands, sampleRateHz);
        const x = freqToX(f, x0, w);
        const y = dbToY(clamp(db, minDb - 8, maxDb + 8), y0, h, minDb, maxDb);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Main EQ Curve + 7% alpha flat fill to 0 dB
    const zeroY = dbToY(0, y0, h, minDb, maxDb);
    const curvePoints: { x: number; y: number }[] = [];
    for (let i = 0; i < LOG_FREQS.length; i++) {
      const f = LOG_FREQS[i];
      const db = computeTotalResponseDb(f, preGainDb, bands, sampleRateHz);
      curvePoints.push({
        x: freqToX(f, x0, w),
        y: dbToY(clamp(db, minDb - 10, maxDb + 10), y0, h, minDb, maxDb),
      });
    }

    if (curvePoints.length > 1) {
      ctx.beginPath();
      ctx.moveTo(curvePoints[0].x, zeroY);
      for (const pt of curvePoints) {
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.lineTo(curvePoints[curvePoints.length - 1].x, zeroY);
      ctx.closePath();
      ctx.fillStyle = activeFill;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(curvePoints[0].x, curvePoints[0].y);
      for (let i = 1; i < curvePoints.length; i++) {
        ctx.lineTo(curvePoints[i].x, curvePoints[i].y);
      }
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    ctx.restore(); // end clip

    // Filter nodes
    bands.forEach((band, idx) => {
      const nx = freqToX(band.freqHz, x0, w);
      const nodeDb = getBandNodeDb(band, preGainDb, sampleRateHz, minDb, maxDb);
      const ny = dbToY(nodeDb, y0, h, minDb, maxDb);
      const isSelected = idx === selectedBandIndex;
      const isDisabled = band.enabled === false;

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(nx, ny, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = isDisabled ? 'rgba(99, 107, 120, 0.20)' : activeHalo;
        ctx.fill();
        ctx.strokeStyle = isDisabled ? '#636B78' : activeColor;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(nx, ny, isSelected ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = isDisabled ? '#4A505C' : isSelected ? '#F2F4F7' : activeColor;
      ctx.fill();
      ctx.strokeStyle = '#0D0F12';
      ctx.lineWidth = 1;
      ctx.stroke();
    });

    ctx.restore();
  }, [bands, oppositeBands, preGainDb, oppositePreGainDb, selectedBandIndex, sampleRateHz, isMonitoring, getPlotRect]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      draw();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => {
    draw();
    if (!isMonitoring) return;
    let raf = 0;
    const tick = () => {
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [draw, isMonitoring]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const { x0, y0, w, h } = getPlotRect(rect.width, rect.height);

    const maxAbsVal = Math.max(
      12,
      Math.abs(preGainDb),
      ...bands
        .filter((b) => b.enabled !== false && filterTypeUsesGain(b.type))
        .map((b) => Math.abs(preGainDb + b.gainDb))
    );
    const dbRange = maxAbsVal > 12.1 ? 20 : 12;
    const minDb = -dbRange;
    const maxDb = dbRange;

    let closestIdx = -1;
    let closestDist = 32;
    bands.forEach((band, idx) => {
      const nx = freqToX(band.freqHz, x0, w);
      const ny = dbToY(getBandNodeDb(band, preGainDb, sampleRateHz, minDb, maxDb), y0, h, minDb, maxDb);
      const dist = Math.hypot(px - nx, py - ny);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = idx;
      }
    });

    if (closestIdx >= 0) {
      onSelectBand(closestIdx);
    } else if (px >= x0 && px <= x0 + w && py >= y0 && py <= y0 + h) {
      let nearestXIdx = 0;
      let nearestXDist = Infinity;
      bands.forEach((band, idx) => {
        const nx = freqToX(band.freqHz, x0, w);
        const dx = Math.abs(px - nx);
        if (dx < nearestXDist) {
          nearestXDist = dx;
          nearestXIdx = idx;
        }
      });
      void yToDb(py, y0, h);
      onSelectBand(nearestXIdx);
    }
  };

  const activeBand = bands[selectedBandIndex];
  const activeType = activeBand ? normalizeEqFilterType(activeBand.type) : 'PK';

  return (
    <div
      ref={containerRef}
      className="relative w-full h-[180px] sm:h-[220px] lg:h-[264px] bg-[#0D0F12] rounded-[6px] overflow-hidden select-none shrink-0"
    >
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        className="block w-full h-full cursor-pointer"
      />
      {activeBand && (
        <div className="pointer-events-none absolute top-1.5 left-9 flex items-center gap-2 text-[11px] font-tnum text-[#A1A8B3]">
          <span className="text-[#4FA3C7]">B{selectedBandIndex + 1}</span>
          <span className="text-[#C99E52]">{activeType}</span>
          {activeBand.enabled === false && <span className="text-[#636B78]">OFF</span>}
          <span>{formatFreq(activeBand.freqHz)}</span>
          {filterTypeUsesGain(activeType) && <span>{formatDb(activeBand.gainDb)}</span>}
          <span>Q {activeBand.q.toFixed(2)}</span>
        </div>
      )}
      <div className="pointer-events-none absolute top-1.5 right-2.5 flex items-center gap-2 text-[11px] font-tnum text-[#636B78]">
        <span>{`LIN ${tapCount}t`}</span>
        {oppositeBands && (
          <>
            <span>·</span>
            <span className="text-[#4FA3C7]">{chMode === 'L' ? (isEn ? 'L Solid' : 'L 実線') : (isEn ? 'L Dash' : 'L 破線')}</span>
            <span>/</span>
            <span className="text-[#E5A94C]">{chMode === 'R' ? (isEn ? 'R Solid' : 'R 実線') : (isEn ? 'R Dash' : 'R 破線')}</span>
          </>
        )}
      </div>
    </div>
  );
};
