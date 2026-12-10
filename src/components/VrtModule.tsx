import { useStore } from '../state/store';
import VrtPane from './VrtPane';
import { findSeries } from '../dicom/library';
import { Btn } from './ui';
import { Box } from 'lucide-react';

/**
 * The VRT module — a volume-rendered 3D view in its own viewport.
 *
 * Self-contained: it owns the VRT renderer, transfer function, scissors tools, bone
 * segmentation settings, and bone-removal cut. The resulting mask is also shared with MPR.
 */
export default function VrtModule() {
  const vrt = useStore((s) => s.vrt)!;
  const exit = useStore((s) => s.exitVrt);
  const studies = useStore((s) => s.studies);

  const series = findSeries(studies, vrt.seriesUid);
  const meta = series?.images[0]?.inst.meta;

  return (
    <div data-vrt className="flex h-full min-h-0 w-full flex-col">
      {/* VRT toolbar */}
      <div className="touch-bar flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-black bg-[#2a2f37] px-3 py-1.5 text-[12px] text-gray-300">
        <span className="flex items-center gap-1.5 font-semibold text-white">
          <Box size={13} /> VRT
        </span>
        <span className="max-w-[220px] truncate text-gray-400">{meta?.seriesDescription || series?.description || '3D'}</span>
        <div className="flex-1" />
        <Btn onClick={exit} primary ariaLabel="Exit VRT">
          Exit VRT
        </Btn>
      </div>
      {/* VRT viewport */}
      <div className="relative min-h-0 flex-1 bg-[#0b0d10] p-[1px]">
        {vrt.status === 'loading' ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-gray-300">
            <div className="text-sm">Building volume…</div>
            <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
              <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(vrt.progress * 100)}%` }} />
            </div>
          </div>
        ) : (
          <div className="h-full w-full">
            <VrtPane key="vrt" />
          </div>
        )}
      </div>
    </div>
  );
}
