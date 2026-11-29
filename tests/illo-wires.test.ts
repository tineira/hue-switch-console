import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildScene } from "@/app/how-to/illo/scenes";
import type { IlloId } from "@/lib/how-to-build";

// The in-wall pictures draw wires as tubes between parts. A wire must never pass through a part
// marked solid in illo/parts.ts (the plate, the switch modules' bodies and rockers, the wall box,
// the taped box's cap, the power module): each sampled point of a tube's centre line, grown by the
// tube's radius, is tested against each solid's own box, in that solid's frame, so a turned plate
// is tested as it is drawn. A box ignores the plate's openings and the cap's windows, so it errs on
// the strict side there. Parts a wire ends in (terminals, lever connectors, J2) are not solid.
const WALL: IlloId[] = [
  "wall-board",
  "wall-j2",
  "wall-tape",
  "wall-usb",
  "wall-before",
  "wall-identify",
  "wall-lamp",
  "wall-offmains",
  "wall-switches",
  "wall-mains",
  "wall-fit",
  "wall-check",
  "wall-after",
  "wall-on",
];

function crossings(id: IlloId): string[] {
  const { root } = buildScene(id);
  root.updateMatrixWorld(true);
  const solids: { m: THREE.Mesh; inv: THREE.Matrix4; box: THREE.Box3 }[] = [];
  const tubes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (m.userData.solid) {
      m.geometry.computeBoundingBox();
      solids.push({ m, inv: m.matrixWorld.clone().invert(), box: m.geometry.boundingBox!.clone() });
    } else if (m.geometry.type === "TubeGeometry") tubes.push(m);
  });
  const found: string[] = [];
  tubes.forEach((t, i) => {
    const { path, radius } = (t.geometry as THREE.TubeGeometry).parameters;
    // The wire's own thickness counts, less a hair: a wire may lie against a part, not in it.
    const grow = radius - 0.3;
    for (const p of path.getSpacedPoints(400)) {
      const w = p.clone().applyMatrix4(t.matrixWorld);
      for (const s of solids)
        if (s.box.clone().expandByScalar(grow).containsPoint(w.clone().applyMatrix4(s.inv))) {
          found.push(`wire ${i} at (${w.x.toFixed(1)}, ${w.y.toFixed(1)}, ${w.z.toFixed(1)})`);
          return;
        }
    }
  });
  return found;
}

describe("in-wall pictures", () => {
  it.each(WALL)("%s: no wire passes through a solid part", (id) => {
    expect(crossings(id)).toEqual([]);
  });
});
