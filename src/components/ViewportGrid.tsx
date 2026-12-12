import { useStore } from '../state/store';
import Viewport from './Viewport';
import MprModule from './MprModule';
import VrtModule from './VrtModule';
import CenterlineModule from './centerline/CenterlineModule';

export default function ViewportGrid() {
  const gridIds = useStore((s) => s.gridIds);
  const layout = useStore((s) => s.layout);
  const maximized = useStore((s) => s.maximized);
  const mpr = useStore((s) => s.mpr);
  const vrt = useStore((s) => s.vrt);

  const centerline = useStore((s) => s.centerline);
  if (centerline) return <CenterlineModule state={centerline} />;

  // MPR module — linked orthogonal planes and curved MPR in its own viewport.
  if (mpr) return <MprModule />;

  // VRT module — volume rendering in its own viewport
  if (vrt) return <VrtModule />;

  // single-viewport maximisation (a regular grid viewport blown up)
  if (maximized && gridIds.includes(maximized)) {
    return (
      <div className="grid h-full w-full bg-[#0b0d10] p-[2px]" style={{ gridTemplateRows: 'minmax(0,1fr)', gridTemplateColumns: 'minmax(0,1fr)' }}>
        <Viewport key={maximized} id={maximized} />
      </div>
    );
  }

  return (
    <div
      className="grid h-full w-full gap-[2px] bg-[#0b0d10] p-[2px]"
      style={{ gridTemplateRows: `repeat(${layout.rows}, minmax(0,1fr))`, gridTemplateColumns: `repeat(${layout.cols}, minmax(0,1fr))` }}
    >
      {gridIds.map((id) => (
        <Viewport key={id} id={id} />
      ))}
    </div>
  );
}
