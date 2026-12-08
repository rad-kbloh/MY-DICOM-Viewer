/**
 * Analysis panel — cross-section, straight-line CPR, diameter table, tortuosity,
 * landing zones with calcium / thrombus grading.
 */
import { useMemo, useState } from 'react';
import { Crosshair, Ruler, GitBranch } from 'lucide-react';
import { useVessel } from '../session';
import { drawSection, drawCpr } from '../views';
import { cprImage } from '../section';
import { cArmAngles } from '../analysis';
import type { CprImage, SectionImage } from '../section';
import type { BranchCandidate, CenterlinePoint } from '../types';
import { clockLabel } from '../geometry';
import { cardCls, label, clamp, useCanvas, dpr } from '../ui';
import { Row, Grade } from './bits';

export default function AnalysisPanel({
  cursorArc,
  setCursorArc,
  win,
  setWin,
  section,
  cpr,
  cursorPoint,
  showOverlay,
  setShowOverlay,
  showOuter,
  setShowOuter,
  branchCpr,
  selectedBranch,
}: {
  cursorArc: number;
  setCursorArc: (v: number) => void;
  win: { wc: number; ww: number };
  setWin: (w: { wc: number; ww: number }) => void;
  section: SectionImage | null;
  cpr: CprImage | null;
  cursorPoint: CenterlinePoint | null;
  showOverlay: boolean;
  setShowOverlay: (v: boolean) => void;
  showOuter: boolean;
  setShowOuter: (v: boolean) => void;
  branchCpr: boolean;
  selectedBranch: BranchCandidate | null;
}) {
  const S = useVessel();
  const analysis = S.analysis;
  const cl = S.cl;
  const [cprZoom, setCprZoom] = useState(1);
  const [cprPan, setCprPan] = useState(0);
  const hitRef = useMemo(() => ({ current: null as null | ((x: number) => number) }), []);

  const branchCprImage = useMemo(() => {
    if (!branchCpr || !S.seg || !S.vol || !cl || !selectedBranch) return null;
    const arc = selectedBranch.ostiumArc;
    return {
      img: cprImage(S.seg, S.vol, cl.pts, Math.max(0, arc - 25), Math.min(cl.length, arc + 35), { heightMm: 40, widthMm: 60, maxCols: 200, maxRows: 110 }),
      label: selectedBranch.name,
    };
  }, [branchCpr, S.seg, S.vol, cl, selectedBranch]);

  const sectionRef = useCanvas(
    (ctx, w, h) => {
      if (!section || !cursorPoint) {
        ctx.fillStyle = '#0d1014';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#5a6472';
        ctx.font = '11px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('no cross-section yet', w / 2, h / 2);
        return;
      }
      drawSection(ctx, {
        img: section,
        w,
        h,
        dpr: dpr(),
        window: win,
        showMeasure: true,
        showClock: true,
        branchMarker: selectedBranch ? { clock: selectedBranch.clock, label: `${clockLabel(selectedBranch.clock)} h` } : null,
        title: `arc ${cursorPoint.arc.toFixed(0)} mm`,
        subtitle: `${(cursorPoint.vox[0]).toFixed(0)}, ${(cursorPoint.vox[1]).toFixed(0)}, ${(cursorPoint.vox[2]).toFixed(0)}`,
      });
    },
    [section, cursorPoint, win, selectedBranch]
  );

  const cprCompactRef = useCanvas(
    (ctx, w, h) => {
      if (!cpr) return;
      const v = drawCpr(ctx, {
        img: cpr,
        opts: {
          fromArc: 0,
          toArc: cl?.length ?? 0,
          cursor: cursorArc,
          window: win,
          zones: analysis?.zones ?? [],
          branches: S.branches,
          markers: [],
          showOverlay,
        },
        w,
        h,
        dpr: dpr(),
        scale: cprZoom,
        panMm: cprPan,
      });
      hitRef.current = v.toArc;
    },
    [cpr, win, cursorArc, analysis, S.branches, showOverlay, cprZoom, cprPan]
  );

  const branchRef = useCanvas(
    (ctx, w, h) => {
      if (!branchCprImage) return;
      const img = branchCprImage.img;
      ctx.fillStyle = '#0d1014';
      ctx.fillRect(0, 0, w, h);
      const pad = 8;
      const side = Math.min(w, h) - pad * 2;
      const off = document.createElement('canvas');
      off.width = img.w;
      off.height = img.h;
      const octx = off.getContext('2d')!;
      const id = octx.createImageData(img.w, img.h);
      for (let i = 0; i < img.w * img.h; i++) {
        const t = clamp((img.hu[i] - (win.wc - win.ww / 2)) / (win.ww || 1), 0, 1);
        const g = Math.round(t * 255);
        const lumen = img.lumen[i] > 0.45;
        id.data[i * 4] = lumen ? Math.min(255, g * 0.4 + 160) : g;
        id.data[i * 4 + 1] = lumen ? Math.min(255, g * 0.4 + 40) : g;
        id.data[i * 4 + 2] = lumen ? Math.min(255, g * 0.4 + 35) : g;
        id.data[i * 4 + 3] = 255;
      }
      octx.putImageData(id, 0, 0);
      // fit width, keep aspect
      const scale = Math.min(side / img.w, side / img.h);
      const dw = img.w * scale;
      const dh = img.h * scale;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, (w - dw) / 2, (h - dh) / 2, dw, dh);
      ctx.fillStyle = '#ffcf9e';
      ctx.font = '10px Arial';
      ctx.fillText(branchCprImage.label, 8, 12);
      // ridge line
      ctx.strokeStyle = 'rgba(127,227,255,0.35)';
      ctx.beginPath();
      ctx.moveTo((w - dw) / 2, (h - dh) / 2 + dh / 2);
      ctx.lineTo((w + dw) / 2, (h - dh) / 2 + dh / 2);
      ctx.stroke();
    },
    [branchCprImage, win]
  );

  const pt = cursorPoint;

  return (
    <div className="p-3">
      <div className="flex items-center gap-2">
        <span className={label}>cross-section</span>
        <div className="ml-auto flex items-center gap-1 text-[10.5px]">
          <button onClick={() => setWin({ wc: 320, ww: 700 })} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 py-[1px] hover:bg-[#4a5260]">soft</button>
          <button onClick={() => setWin({ wc: 600, ww: 1600 })} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 py-[1px] hover:bg-[#4a5260]">contrast</button>
          <button onClick={() => setWin({ wc: 250, ww: 450 })} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 py-[1px] hover:bg-[#4a5260]">calcium</button>
          <label className="ml-1 flex items-center gap-1 text-gray-400"><input type="checkbox" checked={showOverlay} onChange={(e) => setShowOverlay(e.target.checked)} className="accent-[#3d8bfd]" /> contour</label>
        </div>
      </div>
      <div className={`${cardCls} mt-1 flex gap-2 p-2`}>
        <canvas ref={sectionRef} className="aspect-square w-[190px]" data-vessel-section />
        <div className="min-w-0 flex-1">
          {pt ? (
            <>
              <Row k="arc position" v={pt.arc.toFixed(1)} unit="mm" strong />
              <Row k="lumen Ø iso-area" v={pt.dEq ? pt.dEq.toFixed(2) : '—'} unit="mm" strong color="#ffb3a6" />
              <Row k="min / max" v={pt.dEq ? `${pt.dMin.toFixed(1)} / ${pt.dMax.toFixed(1)}` : '—'} unit="mm" />
              <Row k="outer Ø iso-area" v={pt.outerEq ? pt.outerEq.toFixed(2) : '—'} unit="mm" color="#ffd08a" />
              <Row k="outer min / max" v={pt.outerMin ? `${pt.outerMin.toFixed(1)} / ${pt.outerMax?.toFixed(1)}` : '—'} unit="mm" />
              <Row k="wall / thrombus" v={pt.outerEq && pt.dEq ? `${((pt.outerEq - pt.dEq) / 2).toFixed(1)}` : '—'} unit="mm" />
              <Row k="curvature" v={pt.curvature > 0 ? `${(1 / Math.max(1e-6, pt.curvature)).toFixed(0)}` : '∞'} unit="mm radius" />
            </>
          ) : (
            <p className="text-[11.5px] text-gray-500">Trace a centreline to measure.</p>
          )}
          <label className="mt-1 flex items-center gap-1.5 text-[10.5px] text-gray-400">
            <input type="checkbox" checked={showOuter} onChange={(e) => setShowOuter(e.target.checked)} className="accent-[#3d8bfd]" /> outer diameters in profile
          </label>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <span className={label}>straight-line CPR</span>
        <div className="ml-auto flex gap-1 text-[10.5px]">
          <button onClick={() => setCprZoom((s) => clamp(s / 1.3, 0.4, 10))} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 hover:bg-[#4a5260]">−</button>
          <button onClick={() => setCprZoom((s) => clamp(s * 1.3, 0.4, 10))} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 hover:bg-[#4a5260]">+</button>
          <button onClick={() => setCprPan((p) => Math.max(0, p - 40))} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 hover:bg-[#4a5260]" aria-label="pan CPR left">◀</button>
          <button onClick={() => setCprPan((p) => p + 40)} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 hover:bg-[#4a5260]" aria-label="pan CPR right">▶</button>
        </div>
      </div>
      <canvas
        ref={cprCompactRef}
        className={`${cardCls} mt-1 h-[170px] w-full`}
        style={{ cursor: 'crosshair' }}
        data-vessel-cpr-panel
        onPointerDown={(e) => {
          const toArc = hitRef.current;
          if (!toArc) return;
          const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
          setCursorArc(clamp(toArc(e.clientX - r.left), 0, cl?.length ?? 0));
        }}
      />

      {branchCpr && (
        <>
          <div className={`${label} mt-2`}>selected branch</div>
          <canvas ref={branchRef} className={`${cardCls} mt-1 h-[190px] w-full`} data-vessel-branch-cpr />
        </>
      )}

      {analysis && cl && (
        <>
          <div className={`${cardCls} mt-3 p-2.5`}>
            <div className={label}>case summary</div>
            <div className="mt-1">
              <Row k="centreline length" v={cl.length.toFixed(0)} unit="mm" strong />
              <Row k="maximum diameter" v={analysis.maxDiameter.d.toFixed(1)} unit="mm" strong color="#ff9d8f" />
              <Row k="at arc" v={analysis.maxDiameter.arc.toFixed(0)} unit="mm" />
              <Row k="tortuosity index" v={analysis.tortuosity.toFixed(3)} />
              <Row k="worst local angle (±10 mm)" v={`${analysis.maxTort.value.toFixed(0)}°`} />
              <Row k="bifurcation angle" v={`${analysis.bifurcationAngle.toFixed(0)}°`} />
              <Row k="C-arm angulation" v={cArmText(cl.pts)} />
            </div>
          </div>

          <div className={`${cardCls} mt-2 p-2.5`}>
            <div className="flex items-center justify-between">
              <span className={label}>landing zones</span>
              <button onClick={() => S.setZones(null)} className="text-[10px] text-gray-500 underline hover:text-white" title="Recompute from the branches">auto</button>
            </div>
            <table className="mt-1 w-full text-[11px]">
              <thead>
                <tr className="text-gray-500">
                  <th className="text-left font-normal">zone</th>
                  <th className="text-right font-normal">len</th>
                  <th className="text-right font-normal">Ø min–max</th>
                  <th className="text-right font-normal">Ø avg</th>
                  <th className="text-right font-normal">Δ°</th>
                  <th className="text-right font-normal">calc</th>
                  <th className="text-right font-normal">thr</th>
                </tr>
              </thead>
              <tbody>
                {analysis.zones.map((z) => (
                  <tr key={z.key} className="border-t border-[#262c35]">
                    <td className="py-0.5 text-gray-200">{z.label.replace(' artery', '').replace(' landing zone', ' LZ').replace('Proximal neck', 'Prox neck')}</td>
                    <td className="text-right tabular-nums">{z.length.toFixed(0)}</td>
                    <td className="text-right tabular-nums">{z.dMin.toFixed(1)}–{z.dMax.toFixed(1)}</td>
                    <td className="text-right tabular-nums">{z.dAvg.toFixed(1)}</td>
                    <td className="text-right tabular-nums">{z.deltaAngle.toFixed(0)}</td>
                    <td className="py-0.5 text-right"><Grade grade={z.calcGrade} pct={z.calcPct} kind="calc" /></td>
                    <td className="py-0.5 text-right"><Grade grade={z.softGrade} pct={z.softPct} kind="soft" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-[10px] leading-3.5 text-gray-500">
              Diameters are outer (lumen + wall). Δ° = tangent change between the zone ends — the metric stent instructions use
              for angulation. Calcium grade from voxels ≥ 300 HU, thrombus from wall voxels &lt; 150 HU.
            </p>
          </div>

          {S.branches.length > 0 && (
            <div className={`${cardCls} mt-2 p-2.5`}>
              <div className={label}>branch table</div>
              <table className="mt-1 w-full text-[11px]">
                <thead>
                  <tr className="text-gray-500">
                    <th className="text-left font-normal">branch</th>
                    <th className="text-right font-normal">clock</th>
                    <th className="text-right font-normal">Ø</th>
                    <th className="text-right font-normal">len</th>
                    <th className="text-right font-normal">height</th>
                  </tr>
                </thead>
                <tbody>
                  {S.branches.map((b) => (
                    <tr key={b.id} className={`border-t border-[#262c35] ${S.selectedBranch === b.id ? 'text-[#ffd633]' : 'text-gray-100'}`}>
                      <td className="py-0.5">{b.name}</td>
                      <td className="text-right tabular-nums">{clockLabel(b.clock)}</td>
                      <td className="text-right tabular-nums">{b.diameter.toFixed(1)}</td>
                      <td className="text-right tabular-nums">{b.length.toFixed(0)}</td>
                      <td className="text-right tabular-nums">{b.ostiumArc.toFixed(0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pt && (
            <div className={`${cardCls} mt-2 p-2`}>
              <div className="flex items-center gap-1.5">
                <Crosshair size={12} className="text-[#ffd633]" />
                <input
                  type="range"
                  min={0}
                  max={cl.length}
                  step={0.5}
                  value={clamp(cursorArc, 0, cl.length)}
                  onChange={(e) => setCursorArc(+e.target.value)}
                  className="min-w-0 flex-1 accent-[#ffd633]"
                  aria-label="Position along the centreline"
                />
                <span className="w-14 text-right text-[11px] tabular-nums text-gray-300">{cursorArc.toFixed(0)} mm</span>
              </div>
            </div>
          )}
        </>
      )}
      {!analysis && (
        <p className="mt-3 text-[11.5px] text-gray-500">
          The analysis appears after the centreline is traced. It includes the CPR, diameter profile, landing zones and
          tortuosity.
        </p>
      )}
      <div className="mt-2 flex gap-1.5">
        <button onClick={() => S.setTab('stent')} className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11px] hover:bg-[#4a5260]">
          <Ruler size={11} /> Stent plan
        </button>
        <button onClick={() => S.setTab('centreline')} className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11px] hover:bg-[#4a5260]">
          <GitBranch size={11} /> Branches
        </button>
      </div>
    </div>
  );
}

/** ideal C-arm view (LAO/RAO + CRA/CAU) for the whole centreline */
function cArmText(pts: CenterlinePoint[]): string {
  if (pts.length < 2) return '—';
  const a = cArmAngles(pts, 0, pts[pts.length - 1].arc);
  const lr = a.laoRao >= 0 ? 'LAO' : 'RAO';
  const cc = a.craCau >= 0 ? 'CRA' : 'CAU';
  return `${lr} ${Math.abs(a.laoRao).toFixed(0)}° / ${cc} ${Math.abs(a.craCau).toFixed(0)}°`;
}
