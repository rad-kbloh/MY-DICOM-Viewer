import type { Volume } from '../volume';
import { toVoxel, toPatient } from './geometry';
import type { Trace } from './analysis';

/** Empty fields mean the lumen was not measurable, not a diameter of zero. */
export function centerlineCSV(vol: Volume, trace: Trace) {
  const header = 'distance_mm,i,j,k,L_mm,P_mm,S_mm,diameter_mm,min_mm,max_mm,area_mm2,mean_HU,reference_mm,curvature_per_mm';
  const rows = trace.points.map(({ p, s, lumen, reference, curvature }) => {
    const { i, j, k } = toVoxel(vol, p);
    return [s, i, j, k, ...toPatient(vol, p), lumen?.diameter, lumen?.min, lumen?.max, lumen?.area,
      lumen?.hu, reference, curvature].map((n) => n == null ? '' : +n.toFixed(5)).join(',');
  });
  return [header, ...rows].join('\r\n');
}

export function centerlineJSON(vol: Volume, branches: (Trace & { id: number })[]) {
  return JSON.stringify({
    coordinates: 'Patient LPS (mm); voxel indices are zero-based',
    method: 'Image-based CTA centerline estimates; not for diagnostic use',
    branches: branches.map(({ id, seed, end, options, stop, stats, findings, points }) => ({
      id, seedLPS: toPatient(vol, seed), endLPS: end && toPatient(vol, end), options, stop, stats, findings,
      points: points.map(({ p, s, lumen, reference, curvature }) => ({
        distanceMm: s, voxel: toVoxel(vol, p), patientLPS: toPatient(vol, p),
        diameterMm: lumen?.diameter ?? null, minMm: lumen?.min ?? null, maxMm: lumen?.max ?? null,
        areaMm2: lumen?.area ?? null, meanHU: lumen?.hu ?? null, referenceMm: reference, curvaturePerMm: curvature,
      })),
    })),
  }, (_, n) => typeof n === 'number' ? +n.toFixed(6) : n, 2);
}
