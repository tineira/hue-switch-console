import * as THREE from "three";

// Extra parts for the build guide's illustrations, next to the landing's XIAO, headers, antenna
// and Round Display (app/landing/round-model.ts). Everything is in mm, unscaled: the scene puts
// all parts in one group scaled to metres. A mesh's `userData.tone` picks its fill colour in
// the line style (illo/render.ts); `userData.smooth` drops the crease lines of round parts.
// The carrier board and its box follow hue-simple-switch/hardware/v2-fit (build.py, enclosure/).

export type Tone =
  | "hot"
  | "soft"
  | "ok"
  | "danger"
  | "live"
  | "neutral"
  | "earth"
  | "switched"
  | "signal"
  | "pink"
  | "grey"
  | "polyimide"
  | "wago"
  | "resistor"
  | "cap"
  | "brown"
  | "black"
  | "red"
  | "orange"
  | "gold"
  | "tin"
  | "lit"
  | "screen";

const MAT = new THREE.MeshBasicMaterial();

/** Marks a part a drawn wire must never pass through (tests/illo-wires.test.ts checks it). */
export function solid<T extends THREE.Object3D>(o: T): T {
  o.userData.solid = true;
  return o;
}

export function mesh(geo: THREE.BufferGeometry, tone?: Tone, smooth = false): THREE.Mesh {
  const m = new THREE.Mesh(geo, MAT);
  if (tone) m.userData.tone = tone;
  if (smooth) m.userData.smooth = true;
  return m;
}

export function at<T extends THREE.Object3D>(o: T, x: number, y: number, z: number): T {
  o.position.set(x, y, z);
  return o;
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (r: number, h: number, seg = 32) => new THREE.CylinderGeometry(r, r, h, seg);

// A 2D outline (x, y) extruded upward, as world (x, z) over y 0..h.
export function extrude(sh: THREE.Shape, h: number) {
  const g = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false, curveSegments: 32 });
  g.rotateX(Math.PI / 2);
  g.translate(0, h, 0);
  return g;
}

/** A wire through `pts` (mm), as a tube. */
export function wire(pts: [number, number, number][], tone: Tone, r = 0.6): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, "catmullrom", 0.2);
  return mesh(new THREE.TubeGeometry(curve, Math.max(24, pts.length * 16), r, 10, false), tone, true);
}

/** A solder joint: a low cone around a pin. */
export function solder(x: number, y: number, z: number, r = 0.95): THREE.Mesh {
  return at(mesh(new THREE.ConeGeometry(r, 0.8, 20), undefined, true), x, y + 0.4, z);
}

// ---------------------------------------------------------------------------- small parts

/** A slim USB-C cable: metal tongue at z 0..6.6 (the part that goes in), overmould, then the cable. */
/** A stadium outline: straight sides 2·hx long, ends of radius r, centred on the origin. */
function roundedRect(hx: number, r: number): THREE.Shape {
  const sh = new THREE.Shape();
  sh.moveTo(-hx, -r);
  sh.lineTo(hx, -r);
  sh.absarc(hx, 0, r, -Math.PI / 2, Math.PI / 2, false);
  sh.lineTo(-hx, r);
  sh.absarc(-hx, 0, r, Math.PI / 2, Math.PI * 1.5, false);
  return sh;
}

/** A closed outline at depth z, as line-segment pairs for `userData.lines` (render.ts). */
function ring(shape: THREE.Shape, z: number): THREE.BufferGeometry {
  const pts = shape.getPoints(24);
  const seg: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    seg.push(a.x, a.y, z, b.x, b.y, z);
  }
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(seg, 3));
}

/**
 * A USB-C cable, plug along +z from the socket's mouth at z = 6.6 (callers place it there): the
 * metal tongue in the socket, then the overmold a hair in front of the mouth so the socket's own
 * front edge shows between them.
 */
export function usbCable(bend: [number, number, number][] = [[0, 0, 60]]): THREE.Group {
  const g = new THREE.Group();
  const MOUTH = 6.6;
  const GAP = 0.2; // mouth to the tip of the overmold's end bevel
  const BEVEL = 0.4;
  const shell = new THREE.Shape();
  const r = 1.25, hx = 4.15 - r;
  shell.moveTo(-hx, -r);
  shell.lineTo(hx, -r);
  shell.absarc(hx, 0, r, -Math.PI / 2, Math.PI / 2, false);
  shell.lineTo(-hx, r);
  shell.absarc(-hx, 0, r, Math.PI / 2, Math.PI * 1.5, false);
  const tongue = new THREE.ExtrudeGeometry(shell, { depth: MOUTH + GAP, bevelEnabled: false, curveSegments: 12 });
  g.add(mesh(tongue));
  const body = new THREE.Shape();
  const R = 2.3, HX = 4.5 - R;
  body.moveTo(-HX, -R);
  body.lineTo(HX, -R);
  body.absarc(HX, 0, R, -Math.PI / 2, Math.PI / 2, false);
  body.lineTo(-HX, R);
  body.absarc(-HX, 0, R, Math.PI / 2, Math.PI * 1.5, false);
  const over = new THREE.ExtrudeGeometry(body, { depth: 13, bevelEnabled: true, bevelSize: BEVEL, bevelThickness: BEVEL, bevelSegments: 2, curveSegments: 16 });
  const front = MOUTH + GAP + BEVEL;
  const overmold = at(mesh(over, undefined, true), 0, 0, front);
  // Smooth, so no crease lines; but where the plug meets the XIAO its silhouette falls behind
  // the board, and nothing would separate the two. Draw the ring where the end bevel meets the
  // sides (the outline grown by the bevel, at z = 0).
  overmold.userData.lines = ring(roundedRect(HX, R + BEVEL), 0);
  g.add(overmold);
  g.add(wire([[0, 0, front + 13], [0, 0, 26], ...bend], "switched", 1.2));
  return g;
}

/** A solder joint where leads or wires meet in the air: a small blob. */
export function joint(x: number, y: number, z: number, r = 1.1, tone: Tone = "tin"): THREE.Mesh {
  return at(mesh(new THREE.SphereGeometry(r, 20, 12), tone, true), x, y, z);
}

/**
 * A 12 mm panel-mount momentary push button with two solder lugs, the kind that goes in a box
 * lid. Axis along +y: the cap on top, the panel face at y = 0 (the flange sits on it, the nut
 * clamps it from below), the threaded body and the two lugs below. Lug holes at `BUTTON_LUGS`.
 */
export function panelButton(pressed = false): THREE.Group {
  const g = new THREE.Group();
  const capH = pressed ? 1.6 : 4;
  g.add(at(mesh(cyl(4.5, capH, 36), "hot", true), 0, 1.5 + capH / 2, 0));
  g.add(at(mesh(cyl(7, 1.5, 40), undefined, true), 0, 0.75, 0));
  g.add(at(mesh(cyl(6, 12, 40), undefined, true), 0, -6, 0));
  for (let i = 0; i < 4; i++) g.add(at(mesh(cyl(6.2, 0.5, 40), undefined, true), 0, -5.5 - i * 1.8, 0));
  g.add(at(mesh(new THREE.CylinderGeometry(8, 8, 2.4, 6)), 0, -3.2, 0));
  g.add(at(mesh(cyl(5.5, 2, 32), undefined, true), 0, -13, 0));
  for (const x of [-2.5, 2.5]) {
    const sh = new THREE.Shape();
    sh.moveTo(-1.2, 0);
    sh.lineTo(1.2, 0);
    sh.lineTo(1.2, -5.2);
    sh.absarc(0, -5.2, 1.2, 0, -Math.PI, true);
    sh.lineTo(-1.2, 0);
    const hole = new THREE.Path();
    hole.absarc(0, -4.8, 0.55, 0, Math.PI * 2, true);
    sh.holes.push(hole);
    const lug = new THREE.ExtrudeGeometry(sh, { depth: 0.4, bevelEnabled: false, curveSegments: 12 });
    lug.translate(0, 0, -0.2);
    g.add(at(mesh(lug, "gold"), x, -14, 0));
  }
  return g;
}

/**
 * A Hue Bridge, generic and without a logo: a rounded square box (x, z) on y 0..h, the round link
 * button raised in the middle of the top, three status lights in a row along the front edge
 * (+z), and the network cable leaving the back (-z).
 */
export const BRIDGE = { w: 88, h: 24, button: [0, 25.6, 0] as [number, number, number], lights: [0, 24.2, 34] as [number, number, number] };
export function hueBridge(): THREE.Group {
  const g = new THREE.Group();
  const { w, h } = BRIDGE;
  const r = 16;
  const hw = w / 2 - r;
  const sq = new THREE.Shape();
  sq.moveTo(-hw, -w / 2);
  sq.lineTo(hw, -w / 2);
  sq.absarc(hw, -hw, r, -Math.PI / 2, 0, false);
  sq.lineTo(w / 2, hw);
  sq.absarc(hw, hw, r, 0, Math.PI / 2, false);
  sq.lineTo(-hw, w / 2);
  sq.absarc(-hw, hw, r, Math.PI / 2, Math.PI, false);
  sq.lineTo(-w / 2, -hw);
  sq.absarc(-hw, -hw, r, Math.PI, Math.PI * 1.5, false);
  // The body, then a top a little smaller and thinner: the step reads as the rounded top edge.
  const body = mesh(extrude(sq, h - 2.5));
  body.name = "bridge_body";
  g.add(body);
  const top = mesh(extrude(sq, 2.5));
  top.scale.set(0.96, 1, 0.96);
  g.add(at(top, 0, h - 2.5, 0));
  // The link button: a shallow disc standing proud of the top, in a thin ring.
  g.add(at(mesh(cyl(21, 1.6, 64), "hot", true), 0, h + 0.8, 0));
  g.add(at(mesh(cyl(23, 0.3, 64), undefined, true), 0, h + 0.15, 0));
  for (const x of [-8, 0, 8]) g.add(at(mesh(cyl(1.3, 0.4, 20), "ok", true), x, h + 0.2, 34));
  // Network and power sockets on the back, the network cable lying on the table.
  g.add(at(mesh(box(16, 13, 2)), -10, 9, -w / 2 - 1));
  g.add(at(mesh(cyl(3, 2, 24).rotateX(Math.PI / 2), undefined, true), 18, 9, -w / 2 - 1));
  g.add(wire([[-10, 9, -w / 2 - 2], [-10, 7, -w / 2 - 14], [-18, 2, -w / 2 - 26], [-40, 1.5, -w / 2 - 34], [-90, 1.5, -w / 2 - 38]], "switched", 2.4));
  return g;
}

/** Lug holes of `panelButton`, local coords. Either lug can take either wire. */
export const BUTTON_LUGS = { a: [2.5, -18.8, 0] as [number, number, number], b: [-2.5, -18.8, 0] as [number, number, number] };

/** A flat plate w × d (x, z), t thick (y 0..t), with round holes [x, z, r] and slots [x, z, w, h]. */
export function plate(w: number, d: number, t: number, holes: [number, number, number][] = [], slots: [number, number, number, number][] = []) {
  const sh = new THREE.Shape();
  sh.moveTo(-w / 2, -d / 2);
  sh.lineTo(w / 2, -d / 2);
  sh.lineTo(w / 2, d / 2);
  sh.lineTo(-w / 2, d / 2);
  sh.closePath();
  for (const [x, z, r] of holes) {
    const p = new THREE.Path();
    p.absarc(x, z, r, 0, Math.PI * 2, true);
    sh.holes.push(p);
  }
  for (const [x, z, sw, shh] of slots) {
    const r = Math.min(sw, shh) / 2, p = new THREE.Path();
    if (sw >= shh) {
      p.absarc(x + sw / 2 - r, z, r, -Math.PI / 2, Math.PI / 2, false);
      p.absarc(x - sw / 2 + r, z, r, Math.PI / 2, Math.PI * 1.5, false);
    } else {
      p.absarc(x, z + shh / 2 - r, r, 0, Math.PI, false);
      p.absarc(x, z - shh / 2 + r, r, Math.PI, Math.PI * 2, false);
    }
    p.closePath();
    sh.holes.push(p);
  }
  return mesh(extrude(sh, t));
}

const BANDS: Record<string, Tone[]> = { "10k": ["brown", "black", "orange", "gold"], "1k": ["brown", "black", "red", "gold"] };

/** Axial resistor along x, body centred at the origin, leads to ±len/2. */
export function resistor(value: "10k" | "1k", len = 16): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.CapsuleGeometry(1.15, 4.2, 6, 20).rotateZ(Math.PI / 2);
  g.add(mesh(body, "resistor", true));
  BANDS[value].forEach((tone, i) => {
    const x = [-1.9, -0.9, 0.1, 1.9][i];
    g.add(at(mesh(cyl(1.2, 0.5, 20).rotateZ(Math.PI / 2), tone, true), x, 0, 0));
  });
  g.add(wire([[-len / 2, 0, 0], [-3, 0, 0]], "gold", 0.3));
  g.add(wire([[3, 0, 0], [len / 2, 0, 0]], "gold", 0.3));
  return g;
}

/** Ceramic disc capacitor standing up; legs end at (±1.25, -legs, 0). */
export function ceramicCap(legs = 8): THREE.Group {
  const g = new THREE.Group();
  g.add(at(mesh(cyl(2.6, 1.3, 32).rotateX(Math.PI / 2), "cap", true), 0, 2.6, 0));
  g.add(wire([[-1.25, 0.6, 0], [-1.25, -legs, 0]], "gold", 0.25));
  g.add(wire([[1.25, 0.6, 0], [1.25, -legs, 0]], "gold", 0.25));
  return g;
}

/** A light bulb, base down at the origin (height ~50). */
export function bulb(lit: boolean): THREE.Group {
  const g = new THREE.Group();
  g.add(at(mesh(new THREE.SphereGeometry(15, 40, 24), lit ? "lit" : undefined, true), 0, 34, 0));
  g.add(at(mesh(new THREE.CylinderGeometry(8.5, 6.5, 10, 32), lit ? "lit" : undefined, true), 0, 20, 0));
  for (let i = 0; i < 4; i++) g.add(at(mesh(cyl(6.6, 2, 32), undefined, true), 0, 6 + i * 2.6, 0));
  g.add(at(mesh(new THREE.CylinderGeometry(3, 5, 4, 24), undefined, true), 0, 2, 0));
  return g;
}

// ------------------------------------------------------ v2 carrier board (hardware/v2-fit)

type P3 = [number, number, number];

// Board frame, in mm: x and z are KiCad's x and y (KiCad's y points down, so seen from above
// with -z up the screen this is KiCad's top view), y is up from the board's top face, like
// enclosure.scad's z. The numbers come from hue-simple-switch/hardware/v2-fit: build.py (parts),
// enclosure/board.scad (the XIAO and both wire runs) and enclosure/enclosure.scad (tray, cap,
// tape), all of which give KiCad's y before their final mirror.
const V2 = {
  board: [-18.9, -11.85, 19.0, 11.8] as const,
  t: 1.6,
  slot: [-6.75, -5.75, -9.0, 9.0] as const,
  /** The XIAO's pin-grid centre (x, z) and underside: on 8.9 mm sockets and a 2.5 mm header. */
  xiao: [6.58, 11.4, -0.83] as P3,
  floor: -17.8,
  top: 17.7,
  ceil: 16.5,
  wireL: [-16.6, 8.0] as const,
  wireN: [-16.6, 3.0] as const,
};
/** The closed box's outside in the board frame: floor underside and roof top, x and z. */
export const V2_BOX = { x0: V2.board[0], x1: V2.board[2], z0: V2.board[1], z1: V2.board[3], floor: V2.floor, top: V2.top };

/**
 * The switch wires' colours, by J2 pin: one per job, so D0, D1 and GND can be told apart, and
 * none of them like the mains colours these pictures use (brown, blue, green/yellow, dark), so
 * they still read as 3.3 V here. Real wiring is identified by testing, never by colour.
 */
export const J2_TONE: Record<number, Tone> = { 1: "signal", 2: "pink", 7: "grey" };

// J2 pin k (1 to 7; 1-6 are D0-D5, 7 is GND) along KiCad y, and its wire's row under the USB-C.
const j2Pin = (k: number) => (k === 7 ? -3.9 : 8.1 - 2 * (k - 1));
const j2Row = (k: number) => -0.83 - 1.45 * (3 - (k === 7 ? 0 : 7 - k));

/** A wall in the x-y plane: a profile (x, y) extruded through z0..z0 + t. */
function slabX(profile: [number, number][], z0: number, t: number): THREE.Mesh {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(profile.map(([a, b]) => new THREE.Vector2(a, b))), { depth: t, bevelEnabled: false });
  g.translate(0, 0, z0);
  return mesh(g);
}

/** A wall in the z-y plane: a profile (z, y) extruded through x0..x0 + t. */
function slabZ(profile: [number, number][], x0: number, t: number): THREE.Mesh {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(profile.map(([a, b]) => new THREE.Vector2(a, b))), { depth: t, bevelEnabled: false });
  g.rotateY(-Math.PI / 2);
  g.translate(x0 + t, 0, 0);
  return mesh(g);
}

/** A box between two corners. */
function span(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tone?: Tone): THREE.Mesh {
  return at(mesh(box(x1 - x0, y1 - y0, z1 - z0), tone), (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
}

/** A plan outline (x, KiCad y) extruded from y0 to y1. */
function prism(outline: [number, number][], y0: number, y1: number, tone?: Tone, holes: [number, number][][] = []): THREE.Mesh {
  const sh = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)));
  for (const h of holes) sh.holes.push(new THREE.Path(h.map(([a, b]) => new THREE.Vector2(a, b))));
  return at(mesh(extrude(sh, y1 - y0), tone), 0, y0, 0);
}

const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];

export type V2Board = {
  root: THREE.Group;
  xiao: THREE.Object3D | null;
  /** J2 with its mated housing. */
  j2: THREE.Group;
  ps1: THREE.Mesh;
  /**
   * Board-frame points: `L` and `N` (each tail's end), `J<k>` (the end of J2 pin k's wire),
   * `usb` (where usbCable() goes for the XIAO's port), `rv1` (the varistor).
   */
  pts: Record<string, P3>;
  /** Direction each tail leaves its end, board frame. */
  out: Record<string, P3>;
};

/**
 * The v2 board, XIAO side up. `xiao`: the XIAO model to seat (left out: empty sockets), `lift`
 * above its sockets. `pins`: J2's wires, by pin. `wires`: "closed" runs them as in the closed box
 * (under the XIAO, out of the cap's slot, down the end face and on down `along` past the floor,
 * like L and N), "open" out of the board's end with no cap, "none" leaves J2 empty. `tails`: L and
 * N below the floor.
 */
export function v2Board(
  opts: { xiao?: THREE.Object3D | null; lift?: number; pins?: number[]; wires?: "closed" | "open" | "none"; along?: number; tails?: number } = {},
): V2Board {
  const { xiao = null, lift = 0, pins = [1, 2, 7], wires = "closed", along = 6, tails = 8 } = opts;
  const root = new THREE.Group();
  const [bx0, bz0, bx1, bz1] = V2.board;
  const [sx0, sx1, sz0, sz1] = V2.slot;
  root.add(prism(rect(bx0, bz0, bx1, bz1), -V2.t, 0, undefined, [rect(sx0, sz0, sx1, sz1)]));

  // Underneath: PS1 flat against the board (case x -15..19, KiCad y -11.85..8.15, 15 tall).
  const ps1 = solid(span(-15, -V2.t - 15, -11.85, 19, -V2.t, 8.15));
  root.add(ps1);
  // Its four pins, 3.4 proud of the top: AC at the mains end, DC at the USB end.
  for (const [x, z] of [
    [-12.7, 0.65],
    [-12.7, -4.35],
    [16.7, 5.85],
    [16.7, -9.55],
  ])
    root.add(at(mesh(cyl(0.45, 3.4, 12), "tin", true), x, 1.7, z), solder(x, 0, z, 0.9));

  // Mains end: F1 (10.1 x 3.12 x 3.12, along KiCad y), RV1 (8.0 x 6.3, 4.7 tall), the L and N holes.
  root.add(span(-11.06, 0, -0.55, -7.94, 3.12, 9.55, "resistor"));
  const rv1 = span(-16.85, 0, -11.55, -8.85, 4.7, -5.25);
  root.add(rv1);
  for (const [x, z] of [V2.wireL, V2.wireN]) root.add(solder(x, 0, z, 1.3));

  // Low-voltage side: the six RC rows along J2, D1, C1 and C2 at the USB end.
  const rowY = [8.1, 6.1, 4.1, 2.1, 0.1, -1.9];
  rowY.forEach((z, i) => {
    const cx = i < 2 ? 6.1 : 6.4, rx = i < 2 ? 8.85 : 9.5;
    root.add(at(mesh(box(1.6, 0.5, 0.8), "cap"), cx, 0.25, z), at(mesh(box(1.6, 0.5, 0.8), "black"), rx, 0.25, z));
  });
  root.add(at(mesh(box(2.6, 2.2, 4.3), "black"), 17.4, 1.1, -3.8));
  root.add(at(mesh(box(2.0, 1.25, 1.25), "cap"), 13.2, 0.63, -3.4), at(mesh(box(1.25, 1.25, 2.0), "cap"), 16.8, 0.63, 1.6));

  // The XIAO's sockets: 1x6 at D0-D5, 1x2 at 5V and GND, 8.9 tall.
  const [cx, xy, cz] = V2.xiao;
  root.add(span(cx - 6.6, 0, cz - 8.87, cx + 9.14, 8.9, cz - 6.37, "black"));
  root.add(span(cx + 3.56, 0, cz + 6.37, cx + 9.14, 8.9, cz + 8.87, "black"));

  // J2: the 7-pin receptacle along the slot (6.6 tall), its housing mated on top (8.6 with it).
  const j2 = new THREE.Group();
  j2.add(span(-2.65, 0, -5.4, 2.35, 6.6, 9.6));
  j2.add(span(-2.4, 6.6, -5.1, 2.1, 8.6, 9.3, "soft"));
  root.add(j2);

  const xiaoPos: P3 = [cx, xy + lift, cz];
  if (xiao) {
    // USB-C toward +x. With it, the header on the used pins: 6 at D0-D5, 2 at 5V and GND.
    xiao.rotation.y = Math.PI / 2;
    xiao.position.set(...xiaoPos);
    root.add(xiao);
    root.add(span(cx - 6.35, xy - 2.5 + lift, cz - 8.87, cx + 8.89, xy + lift, cz - 6.37, "black"));
    root.add(span(cx + 3.81, xy - 2.5 + lift, cz + 6.37, cx + 8.89, xy + lift, cz + 8.87, "black"));
    // Each header pin: 0.64 square, 6.0 below the plastic into the socket, 2.0 up through the XIAO.
    const pin = (x: number, z: number) => root.add(span(x - 0.32, xy - 8.5 + lift, z - 0.32, x + 0.32, xy + 2 + lift, z + 0.32, "gold"));
    for (let k = 0; k < 6; k++) pin(cx + 7.62 - 2.54 * k, cz - 7.62);
    for (const x of [cx + 7.62, cx + 5.08]) pin(x, cz + 7.62);
  }

  const pts: Record<string, P3> = {
    usb: [cx + 11.7 - 6.6, xy + lift + 1.2 + 1.58, cz],
    rv1: [-12.85, 4.7, -8.4],
  };
  const out: Record<string, P3> = {};

  // L and N: soldered on top, out of the board's underside, stepped 0.9 outward into the
  // tray's groove, then down past the floor (board.scad mains_wires).
  const gx = V2.board[0] + 1.4;
  for (const [name, [x, z], tone] of [
    ["L", V2.wireL, "live"],
    ["N", V2.wireN, "neutral"],
  ] as const) {
    root.add(at(mesh(cyl(0.6, 2.6, 12), "tin", true), x, -0.3, z));
    const end: P3 = [gx, V2.floor - tails, z];
    root.add(wire([[x, -3.0, z], [x, -3.2, z], [gx, -5.8, z], [gx, V2.floor, z], end], tone, 1.4));
    pts[name] = end;
    out[name] = [0, -1, 0];
  }

  // J2's wires, from the housing up, toward +x in one flat row under the XIAO (board.scad j2_wires).
  if (wires !== "none")
    for (const k of pins) {
      const yp = j2Pin(k), yr = j2Row(k);
      const head: P3[] = [[-0.15, 8.8, yp], [0.6, 9.95, yp], [3.5, 9.95, yr], [14.8, 9.95, yr], [16.6, 5.4, yr]];
      const xo = 19.7;
      const tail: P3[] =
        wires === "closed"
          ? [[19.0, 5.4, yr], [xo, 4.4, yr], [xo, V2.floor, yr], [xo, V2.floor - along, yr]]
          : [[19.4, 5.0, yr], [24, 3.5, yr], [24 + along, 2.5, yr]];
      const end = tail[tail.length - 1];
      root.add(wire([...head, ...tail], J2_TONE[k] ?? "signal", 0.65));
      pts[`J${k}`] = end;
      out[`J${k}`] = wires === "closed" ? [0, -1, 0] : [1, 0, 0];
    }
  return { root, xiao, j2, ps1, pts, out };
}

/**
 * The v2 enclosure in the board frame: the cap over the board (a wall through the slot, a roof
 * just over the USB-C, windows where a part is close to the edge, a slot in the end wall for
 * J2's wires) and the tray under it (PS1's two flush sides open, L and N in grooves down its
 * mains end). `tape`: the two wraps, see-through.
 */
export function v2Enclosure(): { cap: THREE.Group; tray: THREE.Group; tape: THREE.Group } {
  const [x0, z0, x1, z1] = V2.board;
  const ceil = V2.ceil;
  const cap = new THREE.Group();
  // Long walls, 0.85 thick, each with its windows cut up from the board.
  cap.add(slabX([[x0, 0], [-17.1, 0], [-17.1, 5.0], [-8.6, 5.0], [-8.6, 0], [0.6, 0], [0.6, 0.7], [12.6, 0.7], [12.6, 0], [x1, 0], [x1, ceil], [x0, ceil]], z0, 0.85));
  cap.add(slabX([[x0, 0], [-3.0, 0], [-3.0, 9.0], [2.7, 9.0], [2.7, 0], [x1, 0], [x1, ceil], [x0, ceil]], z1 - 0.85, 0.85));
  // Mains end, and the USB end with its slot for J2's wires and the window under it.
  cap.add(span(x0, 0, z0 + 0.85, x0 + 0.8, ceil, z1 - 0.85));
  cap.add(slabZ([[z0 + 0.85, 4.2], [-6.18, 4.2], [-6.18, ceil], [z0 + 0.85, ceil]], x1 - 1.65, 1.65));
  cap.add(slabZ([[4.52, 4.2], [7.3, 4.2], [7.3, 0], [z1 - 0.85, 0], [z1 - 0.85, ceil], [4.52, ceil]], x1 - 1.65, 1.65));
  // The wall between mains and low voltage, and its tongue down through the slot.
  cap.add(span(-7.0, 0, z0 + 0.85, -5.5, ceil, z1 - 0.85));
  cap.add(span(-6.65, -1.5, -8.7, -5.85, 0, 8.7));
  cap.add(span(x0, ceil, z0, x1, V2.top, z1));
  cap.children.forEach(solid);

  const tray = new THREE.Group();
  const grooves = (from: number): [number, number][] => [
    [x0, z0],
    [from, z0],
    [from, z1],
    [x0, z1],
    [x0, 9.6],
    [-16.1, 9.6],
    [-16.1, 6.4],
    [x0, 6.4],
    [x0, 4.6],
    [-16.1, 4.6],
    [-16.1, 1.4],
    [x0, 1.4],
  ];
  tray.add(prism(grooves(x1), V2.floor, V2.floor + 1.2));
  // The mains end: grooves for L and N, and above them the pockets where they step out.
  tray.add(prism(grooves(-15.15), V2.floor + 1.2, -V2.t - 4.4));
  for (const [a, b] of [
    [z0, 1.4],
    [4.6, 6.4],
    [9.6, z1],
  ])
    tray.add(prism(rect(x0, a, -15.15, b), -V2.t - 4.4, -V2.t));
  tray.add(span(-15.15, V2.floor + 1.2, 8.35, x1, -V2.t, z1));

  // Two wraps, about 0.2 thick: 19 mm round the cap and the top of the tray, 8 mm below it.
  // On the USB end they also cover J2's wires folded down the end face.
  const tape = new THREE.Group();
  const outer = rect(x0 - 0.2, z0 - 0.2, x1 + 1.5, z1 + 0.2), inner = rect(x0, z0, x1 + 1.3, z1);
  for (const [a, b] of [
    [-9.6, 9.4],
    [-17.6, -9.6],
  ]) {
    const m = prism(outer, a, b, "polyimide", [inner]);
    m.userData.glass = true;
    tape.add(m);
  }
  return { cap, tray, tape };
}

// ------------------------------------------------------------------------- in the wall

/**
 * A flush rectangular wall box for an Italian-style plate, mounted upright: inside 50 × 95,
 * `WALL_D` deep, opening toward +z at z = 0. Cut away on the right and on top so the inside
 * shows. Typical Chilean sizes from retail listings, not a standard.
 */
const WALL_D = 45;
export const WALL_IN = { w: 50, h: 95 };
export function wallBox(): THREE.Group {
  const g = new THREE.Group();
  const { w, h } = WALL_IN, d = WALL_D, t = 2;
  g.add(solid(at(mesh(box(w + 2 * t, h + 2 * t, t)), 0, 0, -d - t / 2)));
  g.add(solid(at(mesh(box(t, h + 2 * t, d)), -(w + t) / 2, 0, -d / 2)));
  g.add(solid(at(mesh(box(w + t, t, d)), -t / 2, -(h + t) / 2, -d / 2)));
  return g;
}

/**
 * A switch module of an Italian-style plate: the rocker in front (z 0 to 4), the body behind it
 * to z -26, two screw terminals on its back face with their openings facing -z (`MODULE`).
 * One position is 45 wide and 22.5 tall; the body is a little smaller.
 */
export function switchModule(): THREE.Group {
  const g = new THREE.Group();
  g.add(solid(at(mesh(box(42, 20, 26)), 0, 0, -13)));
  g.add(solid(at(mesh(box(40, 18, 3)), 0, 0, 2.2)));
  g.add(at(mesh(box(18, 1.2, 0.6)), 0, 4.5, 3.9));
  for (const x of [-11, 11]) {
    g.add(at(mesh(box(8, 8, 5), "soft"), x, 0, -28.5));
    g.add(at(mesh(box(3.4, 3.4, 0.3), "black"), x, 0, -31.1));
    g.add(at(mesh(cyl(2, 0.8, 20), undefined, true), x, 4.4, -28.5));
    g.add(at(mesh(box(3, 0.3, 0.5)), x, 4.9, -28.5));
  }
  return g;
}

/** A module's terminal openings, local; `moduleOut` gives a point `d` mm out along the wire. */
export const MODULE = { a: [-11, 0, -30.8] as P3, b: [11, 0, -30.8] as P3 };
export const moduleOut = (t: "a" | "b", d = 8): P3 => [t === "a" ? -11 : 11, 0, -31 - d];

/** Module positions of the 3-module plate (y), top to bottom. */
export const PLATE_POS = [22.5, 0, -22.5];

/**
 * An Italian-style plate for three modules, upright, its back on the wall (z 0..3): switch
 * modules in the top and bottom positions, a blank cover in the middle one.
 */
export function wallPlate(): { root: THREE.Group; modules: THREE.Group[] } {
  const root = new THREE.Group();
  const sh = new THREE.Shape(rect(-36, -62, 36, 62).map(([a, b]) => new THREE.Vector2(a, b)));
  for (const y of PLATE_POS) sh.holes.push(new THREE.Path(rect(-22.5, y - 11.25, 22.5, y + 11.25).map(([a, b]) => new THREE.Vector2(a, b))));
  root.add(solid(mesh(new THREE.ExtrudeGeometry(sh, { depth: 3, bevelEnabled: false }))));
  const modules = [PLATE_POS[0], PLATE_POS[2]].map((y) => at(switchModule(), 0, y, 0));
  root.add(...modules);
  root.add(solid(at(mesh(box(44, 21.5, 2.6)), 0, PLATE_POS[1], 1.6)));
  return { root, modules };
}

/** WAGO 221-style lever connector with `n` poles, entries facing -x. */
export function leverConnector(n: number): THREE.Group {
  const g = new THREE.Group();
  const p = 5.8;
  // 221-41x: 18.7 long, 8.3 tall with the levers down.
  g.add(at(mesh(box(18, 6.8, n * p), "soft"), 0, 3.4, 0));
  for (let i = 0; i < n; i++) {
    const z = (i - (n - 1) / 2) * p;
    g.add(at(mesh(box(12, 1.5, p - 1.2), "wago"), 2.5, 7.55, z));
    g.add(at(mesh(box(0.3, 3, 3), "black"), -9.1, 3.2, z));
  }
  return g;
}

/** Wire entry of pole `i` of a lever connector, in its local coords; `d` mm out from it. */
export function leverEntry(n: number, i: number, d = 0): [number, number, number] {
  return [-8.5 - d, 3.2, (i - (n - 1) / 2) * 5.8];
}

/**
 * A handheld digital multimeter standing up, front toward +z: body with a display at the top, the
 * rotary dial below it (set to AC volts), three jacks at the bottom, and its red and black test
 * leads hanging down to their probes. About 80 wide and 160 tall with the leads.
 */
export function multimeter(): THREE.Group {
  const g = new THREE.Group();
  // Body in a rubber holster: the holster a little larger than the face.
  g.add(at(mesh(box(76, 150, 30), "soft"), 0, 0, 0));
  g.add(at(mesh(box(66, 138, 2)), 0, 0, 15.6));
  // Display, its digits a dark band, and the selector dial with its pointer at V~.
  g.add(at(mesh(box(54, 30, 1), "black"), 0, 44, 17));
  g.add(at(mesh(box(36, 8, 0.4), "lit"), 4, 44, 17.6));
  g.add(at(mesh(cyl(19, 4, 48).rotateX(Math.PI / 2), undefined, true), 0, -2, 18.6));
  g.add(at(mesh(box(4, 16, 1.2), "black"), -6, 4, 21.2));
  // Jacks: COM (black) and V (red), lower left and lower right.
  const jacks: [number, Tone][] = [
    [-18, "black"],
    [18, "red"],
  ];
  for (const [x, tone] of jacks) {
    g.add(at(mesh(cyl(4.2, 2, 24).rotateX(Math.PI / 2), tone, true), x, -52, 17.4));
    // Lead: out of the jack, down in front of the meter, to a probe lying below it.
    const s = Math.sign(x);
    g.add(wire([[x, -52, 19], [x, -62, 24], [x + s * 6, -84, 22], [x + s * 18, -100, 14]], tone, 1.4));
    const probe = new THREE.Group();
    probe.add(at(mesh(cyl(3.6, 44, 24), tone, true), 0, -22, 0));
    probe.add(at(mesh(cyl(6, 2, 24), tone, true), 0, -45, 0));
    probe.add(at(mesh(cyl(0.9, 12, 12), "tin", true), 0, -52, 0));
    probe.position.set(x + s * 18, -100, 14);
    probe.rotation.z = s * 0.5;
    g.add(probe);
  }
  return g;
}

/** A DIN-rail breaker, lever up (on) or down (off), front toward +z. */
export function breaker(on: boolean): THREE.Group {
  const g = new THREE.Group();
  g.add(at(mesh(box(18, 82, 44)), 0, 0, -22));
  g.add(at(mesh(box(18, 44, 18)), 0, 0, 9));
  const lever = mesh(box(10, 14, 6), on ? "ok" : "danger");
  lever.position.set(0, on ? 7 : -7, 21);
  lever.rotation.x = on ? -0.35 : 0.35;
  g.add(lever);
  return g;
}
