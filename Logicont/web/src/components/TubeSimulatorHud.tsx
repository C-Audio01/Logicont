import React, { useEffect, useMemo, useRef, useState } from 'react';
import { clamp } from '../audio/biquadMath';
import { POWER_TUBE_LUT_SPECS, evaluatePowerTubeLut } from '../data/tubePowerLuts';
import { getHostBridge, getNativeAnalyzerSnapshot } from '../bridge/hostBridge';

interface TubeSimulatorHudProps {
  params: Record<string, number>;
  modId?: string;
  active?: boolean;
}

const CURVE_POINTS = 96;

interface DriverProfile {
  name: string;
  mu: number;
  ka: number;
  alpha: number;
  v0: number;
  sc: number;
  vs: number;
  iaMax: number;
  plateResistance: number;
  vgkSteps: readonly number[];
}

const DRIVER_PROFILES: readonly DriverProfile[] = [
  {
    name: '12AX7',
    mu: 100, ka: 0.0010637222, alpha: 1.45, v0: -0.5866, sc: 0.15, vs: 25,
    iaMax: 0.006, plateResistance: 100000, vgkSteps: [-4, -3, -2, -1, 0],
  },
  {
    name: '12AT7',
    mu: 60, ka: 0.0027035449, alpha: 1.4, v0: -0.3788, sc: 0.15, vs: 22,
    iaMax: 0.012, plateResistance: 47000, vgkSteps: [-6, -4.5, -3, -1.5, 0],
  },
  {
    name: '12AU7',
    mu: 17, ka: 0.00097874385, alpha: 1.3, v0: 0.0014, sc: 0.5, vs: 18,
    iaMax: 0.032, plateResistance: 22000, vgkSteps: [-12, -9, -6, -3, 0],
  },
];

interface SeProfile {
  name: string;
  mu: number;
  ka: number;
  alpha: number;
  v0: number;
  sc: number;
  vs: number;
  standingCurrentA: number;
  windingResistanceOhm: number;
  powerTheveninResistanceOhm: number;
  iaMax: number;
  vgkSteps: readonly number[];
}

const SE_PROFILES: readonly SeProfile[] = [
  {
    name: '300B',
    mu: 3.85, ka: 0.000906, alpha: 1.5, v0: 9.35, sc: 0.75, vs: 35,
    standingCurrentA: 0.06, windingResistanceOhm: 120, powerTheveninResistanceOhm: 150,
    iaMax: 0.16, vgkSteps: [-120, -90, -60, -30, 0],
  },
  {
    name: '2A3',
    mu: 4.2, ka: 0.000846, alpha: 1.5, v0: -2.62, sc: 0.75, vs: 30,
    standingCurrentA: 0.06, windingResistanceOhm: 105, powerTheveninResistanceOhm: 120,
    iaMax: 0.16, vgkSteps: [-90, -67.5, -45, -22.5, 0],
  },
];

function evalPlateCurrent(
  p: { mu: number; ka: number; alpha: number; v0: number; sc: number; vs: number },
  vgk: number,
  vak: number,
): number {
  if (vak <= 0) return 0;
  const z = (vgk + vak / p.mu - p.v0) / p.sc;
  const softplus = z > 32 ? z : z < -32 ? Math.exp(z) : Math.log1p(Math.exp(z));
  const amplitude = p.ka * Math.pow(p.sc * softplus, p.alpha);
  return amplitude * (1 - Math.exp(-vak / p.vs));
}

function solveSeQuiescent(
  profile: SeProfile,
  bPlusSource: number,
  cathodeResistance: number,
): { currentA: number; plateCathodeV: number; gridV: number } {
  let current = profile.standingCurrentA;
  for (let iteration = 0; iteration < 16; ++iteration) {
    const cathode = current * cathodeResistance;
    const bPlus = bPlusSource - current * profile.powerTheveninResistanceOhm;
    const plate = bPlus - current * profile.windingResistanceOhm;
    const vak = plate - cathode;
    const z = vak <= 0 ? -Infinity : (-cathode + vak / profile.mu - profile.v0) / profile.sc;
    const softplus = z > 32 ? z : z < -32 ? Math.exp(z) : Math.log1p(Math.exp(z));
    const exponential = Math.exp(z >= 0 ? -z : z);
    const sigmoid = z >= 0 ? 1 / (1 + exponential) : exponential / (1 + exponential);
    const u = Number.isFinite(z) ? profile.sc * softplus : 0;
    const amplitude = profile.ka * Math.pow(u, profile.alpha);
    const amplitudeDerivative =
      u > 0 ? profile.ka * profile.alpha * Math.pow(u, profile.alpha - 1) * sigmoid : 0;
    const kneeExp = vak > 0 ? Math.exp(-vak / profile.vs) : 1;
    const knee = 1 - kneeExp;
    const tubeCurrent = amplitude * knee;
    const gridDeriv = amplitudeDerivative * knee;
    const plateDeriv = (amplitudeDerivative * knee) / profile.mu + (amplitude * kneeExp) / profile.vs;
    const residual = current - tubeCurrent;
    const deriv =
      1 +
      gridDeriv * cathodeResistance +
      plateDeriv * (profile.powerTheveninResistanceOhm + profile.windingResistanceOhm + cathodeResistance);
    if (!Number.isFinite(deriv) || Math.abs(deriv) < 1e-12) break;
    current = clamp(current - residual / deriv, 0, 0.25);
  }
  const cathodeV = current * cathodeResistance;
  const plateV = bPlusSource - current * (profile.powerTheveninResistanceOhm + profile.windingResistanceOhm);
  return { currentA: current, plateCathodeV: Math.max(0, plateV - cathodeV), gridV: -cathodeV };
}

type HudView = 'driver' | 'output';

export const TubeSimulatorHud: React.FC<TubeSimulatorHudProps> = ({ params, modId, active = false }) => {
  const [traceTick, setTraceTick] = useState(0);
  const trailRef = useRef<Array<{ l: number; r: number; sag: number }>>([]);

  useEffect(() => {
    if (!active || !modId || typeof getHostBridge()?.getAnalyzerSnapshot !== 'function') {
      trailRef.current = [];
      return;
    }
    const timer = window.setInterval(() => {
      const snap = getNativeAnalyzerSnapshot();
      const t = snap?.tube?.[modId];
      if (!t) return;
      const arr = trailRef.current;
      arr.push({ l: t[0], r: t[1], sag: t[2] });
      if (arr.length > 24) arr.shift();
      setTraceTick((n) => (n + 1) & 0x3fff);
    }, 66);
    return () => window.clearInterval(timer);
  }, [active, modId]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tubeIdx = Math.round(clamp(params.tube ?? 0, 0, 3));
  const outputStage = Math.round(clamp(params.outputStage ?? 1, 0, 2));
  const hasOutputView = outputStage === 1 || outputStage === 2;
  const [view, setView] = useState<HudView>('driver');

  const activeView: HudView = view === 'output' && hasOutputView ? 'output' : 'driver';

  const summary = useMemo(() => {
    const plateV = clamp(params.plateVoltage ?? 250, 150, 300);
    const biasPct = clamp(params.bias ?? 0, -50, 50) / 100;
    const dp = DRIVER_PROFILES[Math.min(2, tubeIdx)];
    const midVgk = dp.vgkSteps[Math.floor(dp.vgkSteps.length / 2)];
    const qVgk = midVgk * (1 - biasPct * 0.55);
    let qVak = plateV * 0.55;
    let qIa = evalPlateCurrent(dp, qVgk, qVak);
    // Intersect load line Ia = (plateV - Vak) / Rp quickly via bisection
    let lo = 0, hi = plateV;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) * 0.5;
      const diff = evalPlateCurrent(dp, qVgk, mid) - (plateV - mid) / dp.plateResistance;
      if (diff > 0) hi = mid; else lo = mid;
    }
    qVak = (lo + hi) * 0.5;
    qIa = Math.max(0, (plateV - qVak) / dp.plateResistance);

    const seP = SE_PROFILES[Math.round(clamp(params.seTube ?? 0, 0, 1))];
    const seBPlus = clamp(params.seBPlus ?? 400, 250, 450);
    const seRk = clamp(params.seCathodeResistor ?? 1000, 700, 1300);
    const seQ = solveSeQuiescent(seP, seBPlus, seRk);

    return { plateV, dp, qVgk, qVak, qIa, seP, seBPlus, seRk, seQ };
  }, [params, tubeIdx]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width));
    const h = 160;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);

    if (activeView === 'driver' && tubeIdx === 3 && !hasOutputView) {
      ctx.fillStyle = '#636B78';
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('No tube stage is active.', w / 2, h / 2 + 4);
      return;
    }

    const padL = 36, padR = 12, padT = 18, padB = 24;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';

    const isSe = activeView === 'output' && outputStage === 2;
    const isPP = activeView === 'output' && outputStage === 1;

    const xMaxV = isSe
      ? Math.max(450, summary.seBPlus * 1.1)
      : isPP
        ? Math.max(470, clamp(params.powerBPlus ?? 329.696, 300, 470) * 1.15)
        : summary.plateV;
    const ppZPri = [6.0, 6.6, 8.0][Math.round(clamp(params.primaryImpedance ?? 2, 0, 2))] ?? 8.0;
    const ppBPlus = clamp(params.powerBPlus ?? 329.696, 300, 470);
    const ppLoadLineI = (2 * ppBPlus) / (ppZPri * 1000);
    const yMaxA = isSe
      ? summary.seP.iaMax
      : isPP
        ? ppLoadLineI * 1.25
        : summary.dp.iaMax;

    // Grid
    ctx.strokeStyle = '#1E232B';
    ctx.lineWidth = 1;
    const xTicks = 5, yTicks = 4;
    for (let i = 0; i < xTicks; i++) {
      const f = i / (xTicks - 1);
      const x = padL + f * pw;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.fillStyle = '#636B78';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(xMaxV * f)}V`, x, h - 7);
    }
    for (let i = 0; i < yTicks; i++) {
      const f = i / (yTicks - 1);
      const y = padT + (1 - f) * ph;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      ctx.fillStyle = '#636B78';
      ctx.textAlign = 'right';
      ctx.fillText(`${(yMaxA * f * 1000).toFixed(yMaxA < 0.02 ? 1 : 0)}m`, padL - 4, y + 3);
    }

    const toX = (v: number) => padL + clamp(v / xMaxV, 0, 1) * pw;
    const toY = (ia: number) => padT + (1 - clamp(ia / yMaxA, 0, 1)) * ph;

    if (!isPP) {
      const prof = isSe ? summary.seP : summary.dp;
      // Plate characteristic curves (one per Vgk step)
      prof.vgkSteps.forEach((vgk, idx) => {
        const bright = idx === prof.vgkSteps.length - 1;
        ctx.strokeStyle = bright ? 'rgba(79, 163, 199, 0.9)' : 'rgba(79, 163, 199, 0.42)';
        ctx.lineWidth = bright ? 1.5 : 1.1;
        ctx.beginPath();
        let labelX = 0, labelY = 0, labeled = false;
        for (let i = 0; i < CURVE_POINTS; i++) {
          const vak = (xMaxV * i) / (CURVE_POINTS - 1);
          const ia = evalPlateCurrent(prof, vgk, vak);
          const px = toX(vak);
          const py = toY(ia);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          if (!labeled && (ia >= yMaxA * 0.92 || i === CURVE_POINTS - 1)) {
            labelX = px; labelY = py; labeled = true;
          }
        }
        ctx.stroke();
        if (labeled) {
          ctx.fillStyle = 'rgba(155, 163, 176, 0.85)';
          ctx.textAlign = labelX > padL + pw - 26 ? 'right' : 'left';
          ctx.fillText(`${vgk}V`, labelX + (labelX > padL + pw - 26 ? -2 : 2), Math.max(padT + 8, labelY + 2));
        }
      });

      // Load line
      const zPriK = [2.5, 3.5, 5.0][Math.round(clamp(params.sePrimaryImpedance ?? 1, 0, 2))] ?? 3.5;
      const loadOhm = isSe ? zPriK * 1000 : summary.dp.plateResistance;
      const qV = isSe ? summary.seQ.plateCathodeV : summary.qVak;
      const qI = isSe ? summary.seQ.currentA : summary.qIa;
      const x1 = Math.max(0, qV - (yMaxA - qI) * loadOhm);
      const y1 = qI + (qV - x1) / loadOhm;
      const x2 = Math.min(xMaxV, qV + qI * loadOhm);
      const y2 = Math.max(0, qI - (x2 - qV) / loadOhm);
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(toX(x1), toY(y1)); ctx.lineTo(toX(x2), toY(y2)); ctx.stroke();
      ctx.setLineDash([]);

      // Live operating-point trajectory along the load line (native Shizuku telemetry)
      const trail = trailRef.current;
      if (trail.length > 0) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const halfSpan = 0.42;
        for (let i = 0; i < trail.length; i++) {
          const pt = trail[i];
          const alpha = ((i + 1) / trail.length) * 0.72;
          const tL = clamp(0.5 - pt.l * halfSpan, 0.02, 0.98);
          const tR = clamp(0.5 - pt.r * halfSpan, 0.02, 0.98);
          ctx.fillStyle = `rgba(79, 163, 199, ${alpha.toFixed(2)})`;
          ctx.beginPath(); ctx.arc(toX(x1 + dx * tL), toY(y1 + dy * tL), 2.1, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = `rgba(217, 119, 87, ${alpha.toFixed(2)})`;
          ctx.beginPath(); ctx.arc(toX(x1 + dx * tR), toY(y1 + dy * tR), 2.1, 0, Math.PI * 2); ctx.fill();
        }
      }

      // Quiescent operating point dot
      const qx = toX(qV), qy = toY(qI);
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(qx, qy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0D0F12'; ctx.lineWidth = 1; ctx.stroke();

      // Overlay title & Q-point readout
      ctx.fillStyle = '#F2F4F7';
      ctx.textAlign = 'left';
      ctx.fillText(
        isSe
          ? `${prof.name} SE · Q ${qV.toFixed(0)}V / ${(qI * 1000).toFixed(1)}mA / ${summary.seQ.gridV.toFixed(1)}V`
          : `${prof.name} · Q ${qV.toFixed(0)}V / ${(qI * 1000).toFixed(2)}mA / ${summary.qVgk.toFixed(2)}V`,
        padL + 2, 12,
      );
    } else {
      // Push-Pull output stage view using official EffeTune POWER_TABLES 3D trilinear LUTs
      const pTubeIdx = Math.round(clamp(params.powerTube ?? 0, 0, 3));
      const lutSpec = POWER_TUBE_LUT_SPECS[pTubeIdx];
      const bPlus = ppBPlus;
      const rk = clamp(params.cathodeResistor ?? 270, 270, 500);
      const tapIdx = Math.round(clamp(params.screenTap ?? 0, 0, 2));
      const tapPct = ['0%', '20%', '43%'][tapIdx] ?? '0%';
      const tapRatio = [0.0, 0.2, 0.43][tapIdx] ?? 0.0;
      const fixedVg2 = Math.min(lutSpec.fixedScreenV, bPlus - lutSpec.fixedScreenDropV);

      // Estimate quiescent operating point directly from the official 3D LUT (cathode bias: vgk = -(ia+ig2)*rk)
      let qIa = lutSpec.standingIa;
      let qIg2 = lutSpec.standingIg2;
      let qVgk = -(qIa + qIg2) * rk;
      for (let it = 0; it < 20; it++) {
        const vak = Math.max(0, bPlus - (qIa + qIg2) * rk);
        const vg2 = tapRatio > 0 ? vak : Math.max(0, fixedVg2 - (qIa + qIg2) * rk);
        const vgk = -(qIa + qIg2) * rk;
        const evalRes = evaluatePowerTubeLut(pTubeIdx, vgk, vak, vg2);
        qIa = qIa * 0.65 + evalRes.ia * 0.35;
        qIg2 = qIg2 * 0.65 + evalRes.ig2 * 0.35;
        qVgk = -(qIa + qIg2) * rk;
      }
      const qVak = Math.max(0, bPlus - (qIa + qIg2) * rk);

      // Draw 5 plate characteristic curves directly from the official 3D LUT
      const vgkSteps = [0, 0.25, 0.5, 0.75, 1.0].map((f) => Number((qVgk * 2 * (1 - f)).toFixed(1)));
      vgkSteps.forEach((vgk, k) => {
        const bright = k === vgkSteps.length - 1;
        ctx.strokeStyle = bright ? 'rgba(79, 163, 199, 0.92)' : 'rgba(79, 163, 199, 0.45)';
        ctx.lineWidth = bright ? 1.5 : 1.1;
        ctx.beginPath();
        let labelX = 0, labelY = 0, labeled = false;
        for (let i = 0; i < CURVE_POINTS; i++) {
          const vak = (xMaxV * i) / (CURVE_POINTS - 1);
          const vg2 = tapRatio > 0 ? vak * tapRatio + fixedVg2 * (1 - tapRatio) : fixedVg2;
          const { ia } = evaluatePowerTubeLut(pTubeIdx, vgk, vak, vg2);
          const px = toX(vak), py = toY(ia);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          if (!labeled && (ia >= yMaxA * 0.92 || i === CURVE_POINTS - 1)) {
            labelX = px; labelY = py; labeled = true;
          }
        }
        ctx.stroke();
        if (labeled) {
          ctx.fillStyle = 'rgba(155, 163, 176, 0.85)';
          ctx.textAlign = labelX > padL + pw - 26 ? 'right' : 'left';
          ctx.fillText(`${vgk}V`, labelX + (labelX > padL + pw - 26 ? -2 : 2), Math.max(padT + 8, labelY + 2));
        }
      });

      // Official Push / Pull load line per _pushPullHudAxes(): (0, 2*pb/zp) -> (pb, 0)
      ctx.strokeStyle = 'rgba(201, 158, 82, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(toX(0), toY(ppLoadLineI));
      ctx.lineTo(toX(bPlus), toY(0));
      ctx.stroke();
      ctx.setLineDash([]);

      // Live Push / Pull operating-point trajectory along the official load line
      const ppTrail = trailRef.current;
      if (ppTrail.length > 0) {
        const halfSpan = 0.42;
        for (let i = 0; i < ppTrail.length; i++) {
          const pt = ppTrail[i];
          const alpha = ((i + 1) / ppTrail.length) * 0.72;
          const tL = clamp(0.5 - pt.l * halfSpan, 0.02, 0.98);
          const tR = clamp(0.5 - pt.r * halfSpan, 0.02, 0.98);
          ctx.fillStyle = `rgba(79, 163, 199, ${alpha.toFixed(2)})`;
          ctx.beginPath(); ctx.arc(toX(bPlus * tL), toY(ppLoadLineI * (1 - tL)), 2.1, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = `rgba(217, 119, 87, ${alpha.toFixed(2)})`;
          ctx.beginPath(); ctx.arc(toX(bPlus * tR), toY(ppLoadLineI * (1 - tR)), 2.1, 0, Math.PI * 2); ctx.fill();
        }
      }

      // Quiescent point dot on the LUT curve
      const qx = toX(qVak), qy = toY(qIa);
      ctx.fillStyle = '#C99E52';
      ctx.beginPath(); ctx.arc(qx, qy, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0D0F12'; ctx.lineWidth = 1; ctx.stroke();

      ctx.fillStyle = '#F2F4F7';
      ctx.textAlign = 'left';
      ctx.fillText(
        `${lutSpec.name} ×2 (${tapPct}) LUT · Q ${qVak.toFixed(0)}V / ${(qIa * 1000).toFixed(1)}mA / ${qVgk.toFixed(1)}V`,
        padL + 2, 12,
      );
    }
  }, [activeView, hasOutputView, outputStage, params, summary, tubeIdx, traceTick]);

  return (
    <div className="flex flex-col gap-1.5 rounded-[4px] border border-[#232730] bg-[#0D0F12] p-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setView('driver')}
          className={`px-2 py-0.5 text-[10px] rounded-[3px] border ${
            activeView === 'driver'
              ? 'border-[#4FA3C7] text-[#F2F4F7] bg-[#16232C]'
              : 'border-[#232730] text-[#636B78]'
          }`}
        >
          Stage 1 / Stage 2
        </button>
        {hasOutputView && (
          <button
            type="button"
            onClick={() => setView('output')}
            className={`px-2 py-0.5 text-[10px] rounded-[3px] border ${
              activeView === 'output'
                ? 'border-[#C99E52] text-[#F2F4F7] bg-[#262016]'
                : 'border-[#232730] text-[#636B78]'
            }`}
          >
            {outputStage === 2 ? 'SE Triode' : 'Push / Pull'}
          </button>
        )}
      </div>
      <canvas ref={canvasRef} className="block w-full h-[160px]" />
    </div>
  );
};
