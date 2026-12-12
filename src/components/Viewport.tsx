import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent } from 'react';
import { PLANE_COLORS, useStore } from '../state/store';
import type { ToolId } from '../state/store';
import { findSeries } from '../dicom/library';
import { getFrame } from '../dicom/decode';
import type { Frame, ImageRef } from '../dicom/types';
import { apply, inverse, orientationLabels, planeIntersection, planeNormal, viewMatrix } from '../viewer/math';
import { blendOverlay, matchSlice, resampleHU, resampleKey, setOverlayWL } from '../viewer/fusion';
import type { OverlayWL } from '../viewer/fusion';
import type { ScaleBox } from '../viewer/petScale';
import { quantUnit, seriesQuant, toDisplay } from '../dicom/pet';
import type { Geom, PlaneGeom } from '../viewer/math';
import { defaultWindow, frameId, renderFrame } from '../viewer/render';
import { buildOverlay, drawViewport } from '../viewer/drawViewport';
import type { RefLine } from '../viewer/drawViewport';
import { hitTest, isMeasureTool } from '../viewer/annotations';
import type { Ann, AnnType, MeasureCtx, Pt } from '../viewer/annotations';
import { cursorFromPlane, cursorIndex, cursorInPlane, planeDims, planeOrientation, sliceFrame } from '../viewer/volume';
import { cursorFromRotatedPlane, frameOrientation, isRotated, mprLines, obliqueFrame, obliqueSignature, planeTilt, rotateFrames } from '../viewer/oblique';
import type { Frames } from '../viewer/oblique';
import { shiftImage } from '../viewer/dsa';
import type { Plane, Volume } from '../viewer/volume';
import { boneSlice } from '../viewer/boneSegment';

const canvasRegistry = new Map<string, HTMLCanvasElement>();
export const getViewportCanvas = (id: string) => canvasRegistry.get(id);
const wlRegistry = new Map<string, { wc: number; ww: number }>();
export const getViewportWL = (id: string) => wlRegistry.get(id);

export function imagePlane(ref: ImageRef): PlaneGeom | null {
  const i = ref.inst;
  if (!i.position || !i.orientation) return null;
  const sp = i.pixelSpacing ?? [1, 1];
  return { O: i.position, r: i.orientation[0], c: i.orientation[1], sx: sp[1], sy: sp[0], cols: i.cols, rows: i.rows };
}

interface Latest {
  geom: Geom | null;
  frame: Frame | null;
  size: { w: number; h: number };
  wl: { wc: number; ww: number } | null;
  annKey: string | null;
  volume: Volume | null;
  plane: Plane | null;
  count: number;
}

interface Drag {
  tool: ToolId;
  x0: number;
  y0: number;
  lx: number;
  ly: number;
  acc: number;
  wl0: { wc: number; ww: number } | null;
  ang0: number;
  rot0: number;
  polyline: boolean;
  /** rotating the other MPR planes by dragging a crosshair line */
  obl?: { about: Plane; frames0: Frames; a0: number };
  /** volume-space control points collected for one bone-brush stroke */
  bonePoints?: Array<{ i: number; j: number; k: number }>;
  ann?: { key: string; id: number; mode: 'create' | 'edit'; type: AnnType; handle: number; pts0: Pt[]; p0: Pt };
}

const CURSORS: Partial<Record<ToolId, string>> = {
  pan: 'grab',
  zoom: 'zoom-in',
  scroll: 'ns-resize',
  wl: 'crosshair',
  rotate: 'alias',
  magnify: 'none',
  crosshair: 'crosshair',
  'bone-brush': 'crosshair',
};

export default function Viewport({ id }: { id: string }) {
  const vp = useStore((s) => s.viewports[id]);
  const gridIds = useStore((s) => s.gridIds);
  // Reference lines depend on other panes' series and slice only—not their zoom, pan,
  // window, or other view settings. Keep this selector primitive so unrelated viewport
  // updates don't repaint every canvas in the grid.
  const refLineKey = useStore((s) =>
    s.settings.refLines && !s.viewports[id]?.mprPlane && s.reformat?.viewportId !== id
      ? s.gridIds
          .filter((gid) => gid !== id)
          .map((gid) => {
            const other = s.viewports[gid];
            return `${gid}:${other?.seriesUid ?? ''}:${other?.index ?? 0}`;
          })
          .join('|')
      : ''
  );
  const active = useStore((s) => s.activeId === id);
  const settings = useStore((s) => s.settings);
  const studies = useStore((s) => s.studies);
  const mpr = useStore((s) => s.mpr);
  const reformat = useStore((s) => s.reformat);
  const reformatActive = reformat?.viewportId === id;
  const leftTool = useStore((s) => s.tools.left);
  const selected = useStore((s) => s.selected);
  const bone = useStore((s) => s.bone);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const offRef = useRef<HTMLCanvasElement | null>(null);
  const imgDataRef = useRef<ImageData | null>(null);
  const boneOverlayCache = useRef<{
    volume: Volume;
    plane: Plane;
    mask: Uint8Array;
    index: number;
    cols: number;
    rows: number;
    canvas: HTMLCanvasElement;
  } | null>(null);
  const lastKey = useRef('');
  const dragRef = useRef<Drag | null>(null);
  const wheelAcc = useRef(0);
  /** where the PET colour scale was last painted, for drag hit-testing */
  const petBoxRef = useRef<ScaleBox | null>(null);
  const petDrag = useRef<{ y0: number; wc0: number; ww0: number; span: number; h: number } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [mag, setMag] = useState<{ x: number; y: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [hoverRot, setHoverRot] = useState(false);
  const [hoverScale, setHoverScale] = useState(false);

  // ---------------- source -----------------
  const plane: Plane | null = vp.mprPlane ?? (reformatActive ? reformat!.plane : null);
  const series = vp.mprPlane ? null : findSeries(studies, vp.seriesUid);
  const image: ImageRef | null = series ? series.images[Math.min(vp.index, series.images.length - 1)] ?? null : null;
  const volume = vp.mprPlane && mpr?.status === 'ready' ? mpr.volume : reformatActive && reformat?.status === 'ready' ? reformat.volume : null;
  const mprIndex = volume && plane ? (reformatActive ? reformat!.index : mpr ? cursorIndex(plane, mpr.cursor) : 0) : 0;

  const [loaded, setLoaded] = useState<{ ref: ImageRef; frame: Frame } | null>(null);
  const [error, setError] = useState<{ key: string; msg: string } | null>(null);
  useEffect(() => {
    if (!image || !series) {
      setLoaded(null);
      return;
    }
    let cancelled = false;
    getFrame(image)
      .then((f) => {
        if (cancelled) return;
        setLoaded({ ref: image, frame: f });
        setError(null);
      })
      .catch((e: Error) => {
        if (!cancelled) setError({ key: image.key, msg: e.message });
      });
    for (const d of [1, -1, 2]) {
      const n = series.images[vp.index + d];
      if (n) getFrame(n).catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image?.key]);

  // ---- DSA mask frame
  const [mask, setMask] = useState<{ ref: ImageRef; frame: Frame } | null>(null);
  const maskIdx = vp.dsa && !plane && series && vp.dsaMask != null ? Math.min(vp.dsaMask, series.images.length - 1) : -1;
  const maskKey = maskIdx >= 0 && series ? series.images[maskIdx]?.key ?? null : null;
  useEffect(() => {
    if (!maskKey || !vp.dsa) {
      setMask(null);
      return;
    }
    const ref = series?.images.find((i) => i.key === maskKey);
    if (!ref) {
      setMask(null);
      return;
    }
    let cancelled = false;
    getFrame(ref)
      .then((f) => {
        if (!cancelled && f.samples === 1) setMask({ ref, frame: f });
        else if (!cancelled) setMask(null);
      })
      .catch(() => {
        if (!cancelled) setMask(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maskKey, vp.dsa]);

  // a rotated (oblique) plane is resampled through the crosshair; otherwise the plain stack slice is used
  const rotated = !!(!reformatActive && volume && plane && mpr && isRotated(mpr.frames, volume.zSign));
  const mprFrame = useMemo(() => {
    if (!volume || !plane) return null;
    if (reformatActive) return sliceFrame(volume, plane, mprIndex, { n: 1, mode: 'avg' });
    if (!mpr) return null;
    return rotated ? obliqueFrame(volume, plane, mpr.frames, mpr.cursor, mpr.slab) : sliceFrame(volume, plane, mprIndex, mpr.slab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volume, plane, mprIndex, reformatActive, rotated, rotated ? mpr?.frames : null, rotated ? mpr?.cursor : null, mpr?.slab.n, mpr?.slab.mode]);

  const frame: Frame | null = volume ? mprFrame : image && loaded ? loaded.frame : null;
  const dispRef = loaded?.ref ?? null;
  const errMsg = !plane && image && error && error.key === image.key ? error.msg : null;

  let geom: Geom | null = null;
  let calibrated = false;
  if (frame) {
    if (volume && plane) {
      const d = planeDims(volume, plane);
      geom = { cols: d.cols, rows: d.rows, sx: d.sx, sy: d.sy };
      calibrated = true;
    } else {
      const sp = dispRef?.inst.pixelSpacing;
      geom = { cols: frame.cols, rows: frame.rows, sx: sp ? sp[1] : 1, sy: sp ? sp[0] : 1 };
      calibrated = !!sp;
    }
  }
  const unit = volume ? volume.unit : dispRef?.inst.unit ?? '';
  const annKey = volume
    ? reformatActive
      ? `reformat:${volume.seriesUid}:${plane}:${mprIndex}`
      : rotated
        ? `mpr:${volume.seriesUid}:${plane}:obl:${obliqueSignature(plane!, mpr!.frames, mpr!.cursor, volume)}`
        : `mpr:${volume.seriesUid}:${plane}:${mprIndex}`
    : frame && dispRef
      ? dispRef.key
      : null;
  const anns: Ann[] = useStore((s) => (annKey ? s.annotations[annKey] : undefined)) ?? EMPTY;

  const wl = frame ? vp.wl ?? (volume ? { wc: volume.wc, ww: volume.ww } : defaultWindow(frame, dispRef?.inst)) : null;
  const dsaFrame =
    vp.dsa && !plane && frame && frame.samples === 1 && mask && mask.ref.key === maskKey ? mask.frame : null;

  // ---- second series: fusion overlay or subtraction mask (mapped in patient space)
  const layerMode: 'fusion' | 'subtract' | null = !plane && vp.fusion ? 'fusion' : !plane && vp.subtract ? 'subtract' : null;
  const layerSeries = layerMode ? findSeries(studies, (vp.fusion?.seriesUid ?? vp.subtract?.seriesUid)!) : null;
  const layerGeom = useMemo(() => {
    if (!layerSeries || !dispRef) return null;
    const dg = imagePlane(dispRef);
    if (!dg) return null;
    const geoms: ({ key: string } & PlaneGeom)[] = [];
    for (const im of layerSeries.images) {
      const g = imagePlane(im);
      if (g) geoms.push({ key: im.key, ...g });
    }
    const m = matchSlice(geoms, dg);
    if (!m) return null;
    const idx = geoms.findIndex((g) => g.key === m.key);
    if (idx < 0) return null;
    return { ref: layerSeries.images[idx], srcGeom: geoms[idx] };
  }, [layerSeries?.uid, dispRef?.key]);

  const [layerFrame, setLayerFrame] = useState<{ key: string; frame: Frame } | null>(null);
  useEffect(() => {
    if (!layerGeom) {
      setLayerFrame(null);
      return;
    }
    // clear the previous frame first: geometry and frame must never be mixed, or the
    // resample would project one series' pixels through another series' geometry
    setLayerFrame(null);
    let cancelled = false;
    const wantKey = layerGeom.ref.key;
    getFrame(layerGeom.ref)
      .then((f) => {
        if (!cancelled) setLayerFrame({ key: wantKey, frame: f });
      })
      .catch(() => {
        if (!cancelled) setLayerFrame(null);
      });
    return () => {
      cancelled = true;
    };
  }, [layerGeom?.ref.key]);

  // quantification of the fused series: Bq/ml PET is shown in SUV, and the
  // overlay window is then interpreted in SUV as well
  const layerQuant = useMemo(() => (layerSeries && layerMode === 'fusion' ? seriesQuant(layerSeries) : null), [layerSeries?.uid, layerMode]);
  // ...and of the series on screen, so an opened PET also measures in SUV
  const selfQuant = useMemo(() => (series && !plane ? seriesQuant(series) : null), [series?.uid, plane]);
  const layerGain = layerQuant && layerQuant.needsSuv && layerQuant.suv ? layerQuant.suv.factor : 1;
  const layerUnit = layerQuant ? (layerQuant.needsSuv && layerQuant.suv ? layerQuant.suv.label : quantUnit(layerQuant)) : '';

  const layerResampled = useMemo(() => {
    if (!layerFrame || !layerGeom || !dispRef) return null;
    if (layerFrame.key !== layerGeom.ref.key) return null; // frame still belongs to the previous series
    const dg = imagePlane(dispRef);
    if (!dg) return null;
    return resampleHU(layerFrame.frame, layerGeom.srcGeom, dg, resampleKey(layerGeom.ref.key, dispRef.key));
  }, [layerFrame, layerGeom, dispRef?.key]);



  // DSA mask converted to modality units once, so both subtraction paths share one code path
  const shiftX = vp.dsaShift?.x ?? 0;
  const shiftY = vp.dsaShift?.y ?? 0;
  const dsaHU = useMemo(() => {
    if (!dsaFrame) return null;
    const n2 = dsaFrame.rows * dsaFrame.cols;
    const s = dsaFrame.slope;
    const it = dsaFrame.intercept;
    const loHU = dsaFrame.min * s + it;
    const hiHU = dsaFrame.max * s + it;
    let a: Int16Array | Float32Array;
    if (Number.isInteger(s) && Number.isInteger(it) && loHU >= -32768 && hiHU <= 32767) {
      a = new Int16Array(n2);
      for (let i = 0; i < n2; i++) a[i] = dsaFrame.data[i] * s + it;
    } else {
      a = new Float32Array(n2);
      for (let i = 0; i < n2; i++) a[i] = dsaFrame.data[i] * s + it;
    }
    // pixel shift: register the mask against the live image (edge pixels repeat, no black border)
    if (shiftX || shiftY) a = shiftImage(a, dsaFrame.cols, dsaFrame.rows, shiftX, shiftY);
    return { data: a, min: loHU, max: hiHU };
  }, [dsaFrame, shiftX, shiftY]);
  const count = volume && plane ? planeDims(volume, plane).count : series?.images.length ?? 0;

  const latest = useRef<Latest>({ geom, frame, size, wl, annKey, volume, plane, count });
  latest.current = { geom, frame, size, wl, annKey, volume, plane, count };

  // ---------------- size observer -----------------
  useEffect(() => {
    const el = containerRef.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (canvasRef.current) canvasRegistry.set(id, canvasRef.current);
    return () => {
      canvasRegistry.delete(id);
    };
  }, [id]);

  // ---------------- wheel -----------------
  useEffect(() => {
    const el = containerRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const st = useStore.getState();
      st.setActive(id);
      const L = latest.current;
      let tool = st.tools.wheel;
      if (e.ctrlKey) tool = 'zoom';
      if (tool === 'none' || !L.frame) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (tool === 'scroll') {
        let dir = 0;
        if (Math.abs(dy) >= 50) dir = Math.sign(dy);
        else {
          wheelAcc.current += dy;
          if (Math.abs(wheelAcc.current) >= 40) {
            dir = Math.sign(wheelAcc.current);
            wheelAcc.current = 0;
          }
        }
        if (dir) st.scrollBy(id, st.settings.invertWheel ? -dir : dir);
      } else {
        const cur = st.viewports[id];
        const rect = el.getBoundingClientRect();
        const px = e.clientX - rect.left - L.size.w / 2;
        const py = e.clientY - rect.top - L.size.h / 2;
        const f = Math.exp(-dy * 0.0016);
        const zoom = Math.max(0.05, Math.min(60, cur.zoom * f));
        const real = zoom / cur.zoom;
        st.patchView(id, { zoom, panX: px * (1 - real) + cur.panX * real, panY: py * (1 - real) + cur.panY * real });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [id]);

  // ---------------- drawing -----------------
  const orientInfo = volume && plane ? (rotated ? frameOrientation(volume, mpr!.frames[plane]) : planeOrientation(volume, plane)) : dispRef?.inst.orientation ? { row: dispRef.inst.orientation[0], col: dispRef.inst.orientation[1] } : null;

  const refLines: RefLine[] = [];
  if (frame && geom) {
    if (volume && plane && mpr) {
      if (mpr.crosshair) {
        // the lines are where the other two planes cut this one; they tilt with the planes
        for (const ln of mprLines(volume, plane, mpr.frames, mpr.cursor))
          refLines.push({ a: ln.a, b: ln.b, color: PLANE_COLORS[ln.plane], width: 1.2, handles: mpr.obliqueMode });
      }
    } else if (!reformatActive && settings.refLines && refLineKey && dispRef && series) {
      const target = imagePlane(dispRef);
      if (target) {
        const nT = planeNormal(target);
        const otherViewports = useStore.getState().viewports;
        for (const gid of gridIds) {
          if (gid === id) continue;
          const o = otherViewports[gid];
          if (!o?.seriesUid) continue;
          const os = findSeries(studies, o.seriesUid);
          if (!os || !os.frameOfReference || os.frameOfReference !== series.frameOfReference) continue;
          const oref = os.images[o.index];
          const op = oref && imagePlane(oref);
          if (!op) continue;
          const nO = planeNormal(op);
          const dp = Math.abs(nT[0] * nO[0] + nT[1] * nO[1] + nT[2] * nO[2]);
          if (dp > 0.98) continue;
          const seg = planeIntersection(target, op);
          if (seg) refLines.push({ a: seg[0], b: seg[1], color: '#3ddc84', width: 1.1, dashed: false });
        }
      }
    }
  }

  const meta = series?.images[0]?.inst.meta ?? (reformatActive && reformat ? findSeries(studies, reformat.seriesUid)?.images[0]?.inst.meta : null) ?? (mpr ? findSeries(studies, mpr.seriesUid)?.images[0]?.inst.meta : null) ?? null;

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.w < 2 || size.h < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(size.w * dpr);
    const ph = Math.round(size.h * dpr);
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (wl) wlRegistry.set(id, wl);

    // ---- PET / SUV measurement context (ROI tool and probe) ----
    // A CT fused with PET measures the CT value *and* the PET value under the same
    // pixels; a PET viewed on its own measures in SUV.
    const petSelf = selfQuant && selfQuant.info.kind ? selfQuant : null;
    const petLayer = layerMode === 'fusion' && layerQuant && layerQuant.info.kind ? layerQuant : null;
    const petRef = petSelf ?? petLayer;
    const petCtx: MeasureCtx['pet'] = petRef
      ? {
          absolute: !!petRef.needsSuv,
          unit: petSelf && petRef.needsSuv && petRef.suv ? petRef.suv.label : petRef.info.unit || (petRef.info.kind === 'NM' ? 'CNTS' : 'Bq/ml'),
          toDisplay: (v: number) => toDisplay(petRef, v, !!petRef.needsSuv),
          kind: petRef.info.kind,
          overlay:
            !petSelf && petLayer && layerResampled
              ? {
                  data: layerResampled.data,
                  toDisplay: (v: number) => toDisplay(petLayer, v, !!petLayer.needsSuv),
                  absolute: !!petLayer.needsSuv,
                  unit: petLayer.needsSuv && petLayer.suv ? petLayer.suv.label : petLayer.info.unit,
                  kind: petLayer.info.kind,
                }
              : undefined,
        }
      : undefined;

    let off: HTMLCanvasElement | null = null;
    if (frame && wl) {
      const o = (offRef.current ??= document.createElement('canvas'));
      if (o.width !== frame.cols || o.height !== frame.rows) {
        o.width = frame.cols;
        o.height = frame.rows;
        lastKey.current = '';
        imgDataRef.current = null;
      }
      const layerKey =
        layerResampled && layerMode
          ? `|${layerMode === 'subtract' ? 'S' : 'F'}:${vp.fusion ? `${vp.fusion.palette}:${vp.fusion.opacity}:${vp.fusion.wc}:${vp.fusion.ww}:${layerGain}` : ''}:${layerGeom?.ref.key}`
          : '';
      const key = `${frameId(frame)}|${wl.wc}|${wl.ww}|${vp.invert}|${vp.palette}|${dsaFrame ? `${frameId(dsaFrame)}:${shiftX},${shiftY}` : '-'}${layerKey}`;
      if (key !== lastKey.current) {
        const octx = o.getContext('2d')!;
        const idata = (imgDataRef.current ??= octx.createImageData(frame.cols, frame.rows));
        const diffMask =
          layerMode === 'subtract' && layerResampled
            ? { data: layerResampled.data, min: layerResampled.min, max: layerResampled.max }
            : dsaHU
              ? { data: dsaHU.data, min: dsaHU.min, max: dsaHU.max }
              : null;
        renderFrame(frame, idata, wl, vp.invert, vp.palette, diffMask);
        if (layerMode === 'fusion' && layerResampled && vp.fusion) {
          const applied = blendOverlay(
            idata,
            layerResampled,
            { wc: vp.fusion.wc, ww: vp.fusion.ww },
            vp.fusion.palette,
            vp.fusion.opacity,
            vp.invert,
            { gain: layerGain, unit: layerUnit, absolute: !!layerQuant?.needsSuv }
          );
          void applied;
        }
        octx.putImageData(idata, 0, 0);
        lastKey.current = key;
      }
      off = o;
    }

    // ---- bone segmentation overlay (MPR panes only) ----
    // Cache by the source mask and displayed slice. Pan, zoom, window/level, and hover
    // repaints reuse the already-rasterized canvas instead of allocating fresh pixel
    // buffers; a new slice or edited mask naturally invalidates it.
    let boneOverlay: HTMLCanvasElement | null = null;
    if (!reformatActive && volume && plane && frame && bone?.seriesUid === volume.seriesUid && bone.mask && bone.grid) {
      const cached = boneOverlayCache.current;
      if (
        cached &&
        cached.volume === volume &&
        cached.plane === plane &&
        cached.mask === bone.mask &&
        cached.index === mprIndex &&
        cached.cols === frame.cols &&
        cached.rows === frame.rows
      ) {
        boneOverlay = cached.canvas;
      } else {
        const slice = boneSlice(
          { data: volume.data, cols: volume.cols, rows: volume.rows, depth: volume.depth, sx: volume.sx, sy: volume.sy, sz: volume.sz, min: volume.min, max: volume.max, zSign: volume.zSign },
          bone.mask,
          plane,
          mprIndex
        );
        if (slice && slice.length === frame.cols * frame.rows) {
          const bc = document.createElement('canvas');
          bc.width = frame.cols;
          bc.height = frame.rows;
          const bg = bc.getContext('2d')!;
          const img = bg.createImageData(frame.cols, frame.rows);
          // bone colour: warm amber so it reads against the greyscale CT and the plane accents
          for (let i = 0; i < slice.length; i++) {
            const o = i * 4;
            img.data[o] = 0xff;
            img.data[o + 1] = 0xb0;
            img.data[o + 2] = 0x30;
            img.data[o + 3] = slice[i] ? 220 : 0;
          }
          bg.putImageData(img, 0, 0);
          boneOverlay = bc;
          boneOverlayCache.current = { volume, plane, mask: bone.mask, index: mprIndex, cols: frame.cols, rows: frame.rows, canvas: bc };
        } else boneOverlayCache.current = null;
      }
    } else boneOverlayCache.current = null;

    // The colour bar must mirror the very window that was painted, on every repaint
    // (WC/WW drags, palette, SUV factor, on/off) — so publish it here. It is keyed off
    // vp.fusion and not off layerResampled: scrolling briefly leaves the next PET frame
    // undecoded, and clearing the entry there is what used to make the bar flicker out.
    if (frame && layerMode === 'fusion' && vp.fusion && vp.fusionScale) {
      setOverlayWL(id, {
        lo: vp.fusion.wc - vp.fusion.ww / 2,
        hi: vp.fusion.wc + vp.fusion.ww / 2,
        unit: layerUnit,
        absolute: !!layerQuant?.needsSuv,
        palette: vp.fusion.palette,
        alpha: vp.fusion.opacity,
      });
    } else setOverlayWL(id, null);

    const mc: MeasureCtx = { sx: geom?.sx ?? 1, sy: geom?.sy ?? 1, calibrated, frame, unit, pet: petCtx };
    let zoomPct = 100;
    if (geom) zoomPct = viewMatrix(size.w, size.h, geom, vp).k * geom.sx * 100;

    const inst = dispRef?.inst ?? null;
    const overlay = frame
      ? buildOverlay({
          level: settings.overlay,
          compact: size.w < 600 || size.h < 430,
          meta: inst?.meta ?? meta,
          inst,
          index: volume ? mprIndex : vp.index,
          count,
          wl,
          color: frame.samples === 3,
          zoomPct,
          rotation: vp.rotation,
          plane: volume && plane ? plane[0].toUpperCase() + plane.slice(1) + (rotated && planeTilt(volume, plane, mpr!.frames) > 0.05 ? ` (oblique ${planeTilt(volume, plane, mpr!.frames).toFixed(1)}°)` : '') : null,
          dsa: dsaFrame ? `DSA mask Im ${(maskIdx >= 0 ? maskIdx : 0) + 1}${shiftX || shiftY ? `  ·  shift ${shiftX >= 0 ? '+' : ''}${shiftX}, ${shiftY >= 0 ? '+' : ''}${shiftY} px` : ''}` : null,
          fusion: layerMode === 'fusion' && layerQuant?.info.kind ? `${layerQuant.info.kind === 'NM' ? 'SPECT' : 'PET'} fusion${layerUnit ? ` · ${layerUnit}` : ''}` : null,
          slab: volume && mpr && mpr.slab.n > 1 ? `Slab: ${+(mpr.slab.n * volume.sz).toFixed(1)} mm ${mpr.slab.mode.toUpperCase()}` : null,
          thickness: volume ? volume.sz * (mpr?.slab.n ?? 1) : inst?.sliceThickness,
          location: inst?.sliceLocation ?? null,
          imageSize: frame ? `${frame.cols} x ${frame.rows}${loaded?.ref && inst && inst.numFrames > 1 ? `  (frame ${dispRef!.frame + 1})` : ''}` : '',
        })
      : null;

    const drawn = drawViewport(ctx, {
      w: size.w,
      h: size.h,
      dpr,
      img: off,
      geom,
      view: vp,
      smooth: settings.smooth,
      overlay,
      fontSize: settings.fontSize,
      showRuler: settings.ruler,
      orient: settings.orientation && geom ? orientationLabels(vp, orientInfo) : null,
      anns,
      selectedId: selected && annKey && selected.key === annKey ? selected.id : null,
      mc,
      showAnns: settings.showAnnotations,
      lines: refLines,
      magnifier: mag,
      message: errMsg ? errMsg : image && !frame && !plane ? 'Loading…' : plane && !volume ? (reformatActive ? 'Preparing reformat…' : 'Preparing MPR…') : null,
      hint: !vp.seriesUid && !plane ? 'Empty viewport\nDrag a series from the panel or use Open' : null,
      accent: plane ? PLANE_COLORS[plane] : null,
      // PET colour scale: same box as the millimetre ruler, painted under the labels
      petScale:
        petScaleOn && fusionScaleLive && fusionUnitLive
          ? { ov: { lo: fusionScaleLive.lo, hi: fusionScaleLive.hi, unit: fusionUnitLive, absolute: fusionAbsLive, palette: fusionScaleLive.palette, alpha: fusionScaleLive.alpha }, kind: fusionKindLive }
          : null,
      boneOverlay,
      boneColor: '#ffb030',
      curvePath: volume && plane === 'axial' && mpr?.curvedPath.length
        ? { points: mpr.curvedPath.map((p) => [p.i, p.j] as [number, number]), color: '#59d7ff' }
        : null,
    });
    petBoxRef.current = drawn.petBox;
  });

  // ---------------- interaction -----------------
  const matrixNow = () => {
    const L = latest.current;
    const v = useStore.getState().viewports[id];
    return viewMatrix(L.size.w, L.size.h, L.geom!, v).m;
  };
  const toImage = (x: number, y: number): Pt | null => {
    if (!latest.current.geom) return null;
    const [ix, iy] = apply(inverse(matrixNow()), x, y);
    return { x: ix, y: iy };
  };

  const crosshairAt = (x: number, y: number) => {
    const L = latest.current;
    const st = useStore.getState();
    if (!L.volume || !L.plane || !st.mpr || !st.mpr.crosshair) return;
    const p = toImage(x, y);
    if (!p) return;
    const m = st.mpr;
    st.setCursor(
      isRotated(m.frames, L.volume.zSign)
        ? cursorFromRotatedPlane(L.volume, L.plane, m.frames, m.cursor, p.x, p.y)
        : cursorFromPlane(L.volume, L.plane, m.cursor, p.x, p.y)
    );
  };

  /** Is (x, y) on one of the crosshair lines, away from the centre? (oblique mode: grab it to tilt the other planes) */
  const hitMprLine = (x: number, y: number): boolean => {
    const L = latest.current;
    const m = useStore.getState().mpr;
    if (!m?.volume || !m.crosshair || !L.volume || !L.plane || !L.geom) return false;
    const mat = matrixNow();
    const [cx, cy] = cursorInPlane(L.volume, L.plane, m.cursor);
    const [scx, scy] = apply(mat, cx, cy);
    if (Math.hypot(x - scx, y - scy) < 16) return false; // the centre moves the crosshair
    for (const ln of mprLines(L.volume, L.plane, m.frames, m.cursor)) {
      const a = apply(mat, ln.a[0], ln.a[1]);
      const b = apply(mat, ln.b[0], ln.b[1]);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
      if (Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)) <= 9) return true;
    }
    return false;
  };

  const crosshairDown = (d: Drag, x: number, y: number) => {
    const L = latest.current;
    const m = useStore.getState().mpr;
    if (m?.obliqueMode && m.crosshair && L.volume && L.plane && hitMprLine(x, y)) {
      const p = toImage(x, y);
      if (p) {
        const dims = planeDims(L.volume, L.plane);
        const [cx, cy] = cursorInPlane(L.volume, L.plane, m.cursor);
        d.obl = { about: L.plane, frames0: m.frames, a0: Math.atan2((p.y - cy) * dims.sy, (p.x - cx) * dims.sx) };
        return;
      }
    }
    crosshairAt(x, y);
  };

  const rotateDrag = (d: Drag, x: number, y: number, snap: boolean) => {
    const L = latest.current;
    const m = useStore.getState().mpr;
    if (!d.obl || !L.volume || !m) return;
    const p = toImage(x, y);
    if (!p) return;
    const dims = planeDims(L.volume, d.obl.about);
    const [cx, cy] = cursorInPlane(L.volume, d.obl.about, m.cursor);
    let delta = Math.atan2((p.y - cy) * dims.sy, (p.x - cx) * dims.sx) - d.obl.a0;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    if (snap) delta = Math.round(delta / (Math.PI / 36)) * (Math.PI / 36); // 5° steps
    useStore.getState().setMprFrames(rotateFrames(d.obl.frames0, d.obl.about, delta));
  };

  const updatePending = (x: number, y: number) => {
    const st = useStore.getState();
    const dr = st.drawing;
    if (!dr || dr.vpId !== id) return;
    const pt = toImage(x, y);
    if (!pt) return;
    st.updateAnn(dr.key, dr.id, (a) => {
      const pts = a.points.slice();
      pts[pts.length - 1] = pt;
      return { ...a, points: pts };
    });
  };

  const annDown = (d: Drag, x: number, y: number, tool: AnnType) => {
    const st = useStore.getState();
    const L = latest.current;
    const key = L.annKey;
    if (!key) return;
    const pt = toImage(x, y)!;
    const list = st.annotations[key] ?? [];
    const m = matrixNow();

    // continue click-based tool
    if (st.drawing && st.drawing.vpId === id && st.drawing.key === key) {
      const ann = list.find((a) => a.id === st.drawing!.id);
      if (ann) {
        const type = st.drawing.type;
        if (type === 'polygon' && ann.points.length >= 4) {
          const [fx, fy] = apply(m, ann.points[0].x, ann.points[0].y);
          if (Math.hypot(fx - x, fy - y) < 9) {
            st.finishDrawing();
            return;
          }
        }
        const target = type === 'angle' ? 3 : type === 'cobb' ? 4 : Infinity;
        const pts = ann.points.slice();
        pts[pts.length - 1] = pt;
        if (pts.length >= target) {
          st.updateAnn(key, ann.id, (a) => ({ ...a, points: pts, pending: false }));
          st.setDrawing(null);
          st.selectAnn({ key, id: ann.id });
        } else {
          pts.push({ ...pt });
          st.updateAnn(key, ann.id, (a) => ({ ...a, points: pts }));
        }
        d.polyline = true;
        return;
      }
    }

    // edit existing
    for (let i = list.length - 1; i >= 0; i--) {
      const hit = hitTest(list[i], x, y, m);
      if (hit) {
        st.selectAnn({ key, id: list[i].id });
        d.ann = { key, id: list[i].id, mode: 'edit', type: list[i].type, handle: hit.handle, pts0: list[i].points.map((p) => ({ ...p })), p0: pt };
        return;
      }
    }
    st.selectAnn(null);

    switch (tool) {
      case 'probe': {
        const aid = st.addAnn(key, { type: 'probe', points: [pt] });
        st.selectAnn({ key, id: aid });
        break;
      }
      case 'text':
        st.setTextDialog({ key, x: pt.x, y: pt.y });
        break;
      case 'angle':
      case 'cobb':
      case 'polygon': {
        const aid = st.addAnn(key, { type: tool, points: [pt, { ...pt }], pending: true });
        st.setDrawing({ vpId: id, key, id: aid, type: tool });
        d.polyline = true;
        break;
      }
      case 'pencil': {
        const aid = st.addAnn(key, { type: tool, points: [pt] });
        d.ann = { key, id: aid, mode: 'create', type: tool, handle: 0, pts0: [pt], p0: pt };
        break;
      }
      default: {
        const aid = st.addAnn(key, { type: tool, points: [pt, { ...pt }] });
        d.ann = { key, id: aid, mode: 'create', type: tool, handle: 1, pts0: [pt, pt], p0: pt };
      }
    }
  };

  /** Is the pointer on the PET colour scale? It sits at the left edge, under the labels. */
  const petScaleHit = (x: number, y: number): boolean => {
    const b = petBoxRef.current;
    if (!b || !vp.fusionScale || !vp.fusion) return false;
    return x >= b.hit.x && x <= b.hit.x + b.hit.w && y >= b.hit.y && y <= b.hit.y + b.hit.h;
  };

  /** screen point → volume voxel for the current MPR plane (used by the bone brush) */
  const screenToVoxel = (x: number, y: number): { i: number; j: number; k: number } | null => {
    const L = latest.current;
    if (!L.volume || !plane || !mpr) return null;
    const p = toImage(x, y);
    if (!p) return null;
    const c = isRotated(mpr.frames, L.volume.zSign)
      ? cursorFromRotatedPlane(L.volume, plane, mpr.frames, mpr.cursor, p.x, p.y)
      : cursorFromPlane(L.volume, plane, mpr.cursor, p.x, p.y);
    return { i: c.i, j: c.j, k: c.k };
  };

  const appendBrushPoint = (d: Drag, x: number, y: number) => {
    const voxel = screenToVoxel(x, y);
    const vol = latest.current.volume;
    if (!voxel || !vol) return;
    const points = (d.bonePoints ??= []);
    const last = points[points.length - 1];
    if (last && Math.hypot((voxel.i - last.i) * vol.sx, (voxel.j - last.j) * vol.sy, (voxel.k - last.k) * vol.sz) < 0.25) return;
    points.push(voxel);
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button > 2) return;
    const st = useStore.getState();
    st.setActive(id);
    const L = latest.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    // dragging the PET colour scale moves (or, near its ends, widens) the overlay window
    const b = petBoxRef.current;
    if (e.button === 0 && b && petScaleHit(x, y)) {
      // read the window from the store, the same source the bar and the blend use:
      // the overlay cache is only filled after a paint and can lag a scroll
      const fus = st.viewports[id]?.fusion;
      if (fus) {
        const span = Math.max(fus.ww, 1e-6);
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
        petDrag.current = { y0: y, wc0: fus.wc, ww0: span, span, h: Math.max(1, b.h) };
        return;
      }
    }
    const tool: ToolId = e.button === 0 ? st.tools.left : e.button === 1 ? st.tools.middle : st.tools.right;
    if (!L.frame || !L.geom) return;
    if (e.button === 0 && plane === 'axial' && st.mpr?.curvedDrawing) {
      e.preventDefault();
      const point = screenToVoxel(x, y);
      if (point) st.addCurvedMprPoint(point);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    const v = st.viewports[id];
    const d: Drag = { tool, x0: x, y0: y, lx: x, ly: y, acc: 0, wl0: L.wl, ang0: 0, rot0: v.rotation, polyline: false };
    dragRef.current = d;
    if (tool === 'bone-brush') {
      appendBrushPoint(d, x, y);
      return;
    }
    if (isMeasureTool(tool)) annDown(d, x, y, tool);
    else if (tool === 'rotate') d.ang0 = Math.atan2(y - (L.size.h / 2 + v.panY), x - (L.size.w / 2 + v.panX));
    else if (tool === 'magnify') setMag({ x, y });
    else if (tool === 'crosshair') crosshairDown(d, x, y);
  };

  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const pd = petDrag.current;
    if (pd) {
      const vpNow = useStore.getState().viewports[id];
      if (vpNow.fusion) {
        const dy = y - pd.y0;
        // the bar spans the whole window, so 1 px = span / height in display units
        const k = pd.span / pd.h;
        const wc = pd.wc0 - dy * k;
        const atEnd = y < (petBoxRef.current?.y ?? 0) + 6 || y > (petBoxRef.current?.y ?? 0) + (petBoxRef.current?.h ?? 0) - 6;
        const ww = atEnd ? Math.max(Math.abs(pd.ww0 + dy * k * 2), pd.span * 0.02) : Math.max(pd.ww0, 1e-6);
        useStore.getState().setFusion(id, { ...vpNow.fusion, wc, ww });
      }
      return;
    }
    const d = dragRef.current;
    if (!d) {
      updatePending(x, y);
      const sm = useStore.getState();
      const hov = !!(sm.mpr?.obliqueMode && sm.tools.left === 'crosshair' && hitMprLine(x, y));
      if (hov !== hoverRot) setHoverRot(hov);
      const hs = petScaleHit(x, y);
      if (hs !== hoverScale) setHoverScale(hs);
      return;
    }
    const L = latest.current;
    const st = useStore.getState();
    const v = st.viewports[id];
    const dx = x - d.lx;
    const dy = y - d.ly;
    switch (d.tool) {
      case 'wl': {
        if (!d.wl0 || !L.frame) break;
        const f = L.frame;
        const range = Math.max(Math.abs((f.max - f.min) * f.slope), 1e-3);
        const k = L.frame.samples === 3 ? 1 : Math.max(range / 700, 1e-3);
        const ww = Math.max(d.wl0.ww + (x - d.x0) * k, Math.max(range * 1e-4, 1e-3));
        st.setWL(id, { wc: d.wl0.wc + (y - d.y0) * k, ww });
        break;
      }
      case 'scroll': {
        d.acc += dy;
        const step = Math.max(3, Math.min(12, (L.size.h / Math.max(L.count, 1)) * 1.5));
        const n = Math.trunc(d.acc / step);
        if (n) {
          d.acc -= n * step;
          st.scrollBy(id, n);
        }
        break;
      }
      case 'zoom': {
        const f = Math.exp(-dy * 0.008);
        const zoom = Math.max(0.05, Math.min(60, v.zoom * f));
        const real = zoom / v.zoom;
        st.patchView(id, { zoom, panX: v.panX * real, panY: v.panY * real });
        break;
      }
      case 'pan':
        st.patchView(id, { panX: v.panX + dx, panY: v.panY + dy });
        break;
      case 'rotate': {
        const a = Math.atan2(y - (L.size.h / 2 + v.panY), x - (L.size.w / 2 + v.panX));
        const odd = v.flipH !== v.flipV;
        let deg = d.rot0 + ((odd ? -1 : 1) * ((a - d.ang0) * 180)) / Math.PI;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        st.patchView(id, { rotation: ((deg % 360) + 360) % 360 });
        break;
      }
      case 'magnify':
        setMag({ x, y });
        break;
      case 'crosshair':
        if (d.obl) rotateDrag(d, x, y, e.shiftKey);
        else crosshairAt(x, y);
        break;
      case 'bone-brush':
        appendBrushPoint(d, x, y);
        break;
      default: {
        if (d.polyline) {
          updatePending(x, y);
          break;
        }
        const a = d.ann;
        if (!a) break;
        const p = toImage(x, y);
        if (!p) break;
        if (a.mode === 'create') {
          if (a.type === 'pencil') st.updateAnn(a.key, a.id, (an) => ({ ...an, points: [...an.points, p] }));
          else st.updateAnn(a.key, a.id, (an) => ({ ...an, points: [an.points[0], p] }));
        } else if (a.handle >= 0) {
          st.updateAnn(a.key, a.id, (an) => ({ ...an, points: a.pts0.map((q, i) => (i === a.handle ? p : q)) }));
        } else {
          const ddx = p.x - a.p0.x;
          const ddy = p.y - a.p0.y;
          st.updateAnn(a.key, a.id, (an) => ({ ...an, points: a.pts0.map((q) => ({ x: q.x + ddx, y: q.y + ddy })) }));
        }
      }
    }
    d.lx = x;
    d.ly = y;
  };

  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    if (petDrag.current) {
      petDrag.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      return;
    }
    const d = dragRef.current;
    dragRef.current = null;
    setMag(null);
    if (!d) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (d.tool === 'bone-brush') {
      const st = useStore.getState();
      const boneState = st.bone;
      if (boneState?.mask && d.bonePoints?.length) st.brushStroke(d.bonePoints, boneState.brushSize, boneState.brush);
      return;
    }
    const a = d.ann;
    if (a && a.mode === 'create') {
      const st = useStore.getState();
      const rect = e.currentTarget.getBoundingClientRect();
      const moved = Math.hypot(e.clientX - rect.left - d.x0, e.clientY - rect.top - d.y0);
      const list = st.annotations[a.key] ?? [];
      const ann = list.find((q) => q.id === a.id);
      const tooSmall = a.type === 'pencil' ? (ann?.points.length ?? 0) < 3 : moved < 4;
      if (tooSmall) st.removeAnn(a.key, a.id);
      else st.selectAnn({ key: a.key, id: a.id });
    }
  };

  const onDoubleClick = () => {
    const st = useStore.getState();
    if (st.drawing && st.drawing.vpId === id && st.drawing.type === 'polygon') {
      st.finishDrawing();
      return;
    }
    // MPR planes can always be maximised; in the grid a measurement tool owns double-clicks
    if (!plane && isMeasureTool(st.tools.left)) return;
    if (plane || st.gridIds.length > 1 || st.maximized) st.toggleMaximize(id);
  };

  const onDrop = (e: React.DragEvent) => {
    setDragOver(false);
    const uid = e.dataTransfer.getData('application/x-series');
    if (uid && !plane) {
      e.preventDefault();
      e.stopPropagation();
      useStore.getState().assignSeries(id, uid);
    }
  };

  // The bar mirrors vp.fusion — the very window the blend uses — so it is derived here,
  // during render, instead of being read back from the cache the paint effect writes.
  // That cache is only updated *after* a commit, so deriving from it meant a freshly
  // loaded slice (i.e. every scroll step) rendered the bar with the previous value and
  // then published null; because publishing does not re-render, the bar stayed gone.
  // It also no longer depends on layerResampled: the bar is about the window, not the
  // pixels, so it must not blink out while the next PET frame is still decoding.
  const scaleBar = !!(!plane && vp.fusion && layerQuant?.info.kind && !error);
  const petScaleOn = scaleBar && vp.fusionScale;
  const fusionScaleLive: OverlayWL | null = petScaleOn && vp.fusion && layerQuant
    ? {
        lo: vp.fusion.wc - vp.fusion.ww / 2,
        hi: vp.fusion.wc + vp.fusion.ww / 2,
        unit: layerUnit,
        absolute: !!layerQuant.needsSuv,
        palette: vp.fusion.palette,
        alpha: vp.fusion.opacity,
      }
    : null;
  const fusionUnitLive = fusionScaleLive?.unit ?? '';
  const fusionAbsLive = fusionScaleLive?.absolute ?? false;
  const fusionKindLive = layerQuant?.info.kind === 'NM' ? 'SPECT' : 'PET';

  let cursor = CURSORS[leftTool] ?? 'crosshair';
  if (isMeasureTool(leftTool)) cursor = 'crosshair';
  if (mag) cursor = 'none';
  if (hoverRot && leftTool === 'crosshair') cursor = 'grab';
  if (hoverScale) cursor = 'ns-resize';

  return (
    <div
      ref={containerRef}
      className={`relative min-h-0 min-w-0 overflow-hidden bg-black ${active ? 'outline outline-[1.5px] -outline-offset-[1.5px] outline-[#3d8bfd]' : 'outline outline-1 -outline-offset-1 outline-[#262b33]'}`}
      style={{ cursor, touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseDown={(e) => e.preventDefault()}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onDoubleClick={onDoubleClick}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-series') && !plane) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full" style={{ width: '100%', height: '100%' }} />
      {dragOver && <div className="pointer-events-none absolute inset-0 border-2 border-dashed border-[#3d8bfd] bg-[#3d8bfd]/10" />}
    </div>
  );
}

const EMPTY: Ann[] = [];
