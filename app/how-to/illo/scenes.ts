import * as THREE from "three";
import { DIAL_SIZE, HDR_Z, buildAntenna, buildDisplay, buildHeaders, buildXiao, drawDial, monoFont } from "@/app/landing/round-model";
import {
  BRIDGE,
  BUTTON_LUGS,
  J2_TONE,
  MODULE,
  PLATE_POS,
  V2_BOX,
  WALL_IN,
  at,
  box,
  breaker,
  bulb,
  ceramicCap,
  hueBridge,
  joint,
  leverConnector,
  leverEntry,
  mesh,
  moduleOut,
  multimeter,
  panelButton,
  plate,
  resistor,
  solder,
  usbCable,
  v2Board,
  v2Enclosure,
  wallBox,
  wallPlate,
  wire,
  type Tone,
} from "@/app/how-to/illo/parts";
import type { Anchor, Mark, Note, SceneDef, V3 } from "@/app/how-to/illo/render";
import type { IlloId } from "@/lib/how-to-build";

// One scene per illustration in the build guide (lib/how-to-build.ts names them). All in mm.
// XIAO-local: component side +y, USB-C at +z, D0–D6 pads on +x (D0 nearest USB-C), 5V, GND,
// 3V3 on -x (same pad map as app/landing/simple-render.ts).

export type { IlloId };

const T = 1.2; // XIAO board thickness
const PAD = (i: number): V3 => [7.62, T, 7.62 - i * 2.54]; // D0..D5
const GND: V3 = [-7.62, T, 5.08];
const V33: V3 = [-7.62, T, 2.54];
const BOOT: V3 = [-5.2, T + 0.5, 8.9];
// BOOT mirrored across the USB-C socket.
const RESET: V3 = [5.2, T + 0.5, 8.9];
const LED: V3 = [-5.3, T + 1.2, 4.8];
const JACK: V3 = [3.8, T + 1.3, -9.0];
const USB_MOUTH_Z = 11.7;

// Model roots come scaled to metres; the scene is in mm.
function part<O extends THREE.Object3D>(o: O): O {
  o.scale.setScalar(1);
  return o;
}

const xiao = () => part(buildXiao());

function group(...children: THREE.Object3D[]) {
  const g = new THREE.Group();
  if (children.length) g.add(...children);
  return g;
}

function dialTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = DIAL_SIZE;
  drawDial(c.getContext("2d")!, { page: 0, on: true, level: 64, scene: 0 }, monoFont());
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Screen off (no power yet) unless `on`; DIP switches as shipped (OFF) unless `dipOn`.
function display({ on = false, dipOn = false, dialTurn = 0 }: { on?: boolean; dipOn?: boolean; dialTurn?: number } = {}) {
  const { root, screen } = buildDisplay(new THREE.MeshBasicMaterial(), { dipOn });
  if (on) {
    const t = dialTexture();
    t.center.set(0.5, 0.5);
    t.rotation = dialTurn;
    screen.userData.texture = t;
  } else screen.userData.tone = "black";
  return part(root);
}

const DIP_Z = HDR_Z - 12.1;

/** XIAO with its headers soldered (long pins down, soldered on the chip side), optionally with the antenna on. */
function xiaoWithHeaders(opts: { antenna?: boolean; hotSolder?: boolean } = {}) {
  const g = new THREE.Group();
  const x = xiao();
  g.add(x);
  const h = part(buildHeaders());
  h.rotation.x = Math.PI;
  h.position.y = 3;
  g.add(h);
  for (const side of [-1, 1])
    for (let i = 0; i < 7; i++) {
      const s = solder(side * 7.62, T, (i - 3) * 2.54);
      if (opts.hotSolder) s.userData.tone = "hot";
      g.add(s);
    }
  if (opts.antenna) g.add(sideAntenna());
  return { g, x };
}

/** The antenna plugged in and lying to one side, clear of the XIAO and the display. */
// Like the real flat antenna: amber film with a copper meander, the coax soldered at one end.
const ANT_AT: V3 = [-8, T + 2.05, -40];
function sideAntenna() {
  const g = new THREE.Group();
  const top = ANT_AT[1], cx = ANT_AT[0], cz = ANT_AT[2], L = 16;
  g.add(at(mesh(new THREE.BoxGeometry(10, 0.25, L), "polyimide"), cx, top, cz));
  const ty = top + 0.14, z0 = cz - L / 2;
  for (let i = 0; i < 5; i++) g.add(at(mesh(new THREE.BoxGeometry(7.4, 0.04, 0.6), "brown"), cx, ty, z0 + 1.6 + i * 2.1));
  for (let i = 0; i < 4; i++) g.add(at(mesh(new THREE.BoxGeometry(0.6, 0.04, 2.1), "brown"), cx + (i % 2 ? -3.4 : 3.4), ty, z0 + 2.65 + i * 2.1));
  const feed = cz + L / 2 - 0.6; // the coax is soldered at the end nearest the XIAO
  g.add(at(mesh(new THREE.SphereGeometry(0.7, 16, 8).scale(1, 0.5, 1.4), undefined, true), cx, ty + 0.1, feed));
  g.add(at(mesh(new THREE.CylinderGeometry(1, 1, 1.3, 32), undefined, true), JACK[0], JACK[1] + 0.65, JACK[2]));
  g.add(wire([[JACK[0], JACK[1] + 1.1, JACK[2]], [JACK[0] - 6, top + 0.8, JACK[2] - 1.5], [cx + 1.5, top + 0.5, feed + 4], [cx, top + 0.3, feed]], "switched", 0.55));
  return g;
}

/** The antenna with its plug `lift` mm above the U.FL socket, cable and FPC toward +x. */
function antennaOnJack(lift: number) {
  const a = part(buildAntenna());
  a.rotation.y = -Math.PI / 2;
  a.position.set(JACK[0] + 32.5, JACK[1] - 0.1 + lift, JACK[2]);
  return a;
}

function usbAt(x: number, y: number, z: number, bend: V3[] = [[0, 0, 60]]) {
  return at(usbCable(bend), x, y, z);
}

const note = (text: string, o: THREE.Object3D | undefined, p: V3, side?: "left" | "right", tone?: Note["tone"]): Note => ({
  text,
  at: { o, p },
  side,
  tone,
});
const A = (o: THREE.Object3D | undefined, p: V3): Anchor => ({ o, p });
/** A callout with a part balloon: `n` is the number of the matching row in the buy list. */
const balloon = (n: number, text: string, o: THREE.Object3D | undefined, p: V3, side?: "left" | "right"): Note => ({ ...note(text, o, p, side), n });

// ---------------------------------------------------------------------------------- Round

function roundKit(): SceneDef {
  const root = group();
  const d = at(display(), -36, 0, 0);
  const x = at(xiao(), 4, 0, -16);
  const h = part(buildHeaders());
  h.rotation.z = Math.PI / 2;
  h.position.set(34, 1.3, 4); // below the XIAO, clear of its callout
  const a = part(buildAntenna());
  a.rotation.y = Math.PI / 2;
  a.position.set(14, 0, 22);
  root.add(d, x, h, a);
  return {
    root,
    dir: [0.45, 1.7, 1.2],
    pad: 1.04,
    notes: [
      balloon(1, "Round Display", d, [-17, 6.5, 8], "left"),
      balloon(2, "XIAO ESP32-S3", x, [8.9, T, -5], "right"),
      balloon(3, "Pin headers", h, [0, 11, 3], "right"),
      balloon(4, "2.4 GHz antenna", a, [0, 0.3, -24], "left"),
    ],
  };
}

function roundHeaders(): SceneDef {
  const { g, x } = xiaoWithHeaders({ hotSolder: true });
  return {
    root: group(g),
    dir: [1.0, 0.7, -0.6],
    pad: 1.08,
    notes: [
      note("Solder all 14 pins on the chip side", x, [7.62, T + 0.8, 0], "right", "hot"),
      note("Plastic strip on the back", x, [7.62, -1.3, 2.54], "right"),
      note("Long pins point away from the chip", x, [7.62, -8.2, -7.62], "right"),
      note("USB-C", x, [0, T + 1.6, 10.5], "left"),
      note("Same on the other row", x, [-7.62, T + 0.8, -2.54], "left"),
    ],
  };
}

function roundAntenna(): SceneDef {
  const { g, x } = xiaoWithHeaders();
  const a = antennaOnJack(9);
  const root = group(g, a);
  return {
    root,
    dir: [0.35, 0.9, 1.3],
    fit: [x, a],
    pad: 1.05,
    notes: [
      note("U.FL socket", x, JACK, "left", "hot"),
      note("Antenna plug: straight down until it clicks", a, [0, 1.4, 32.5], "right"),
      note("Flat antenna: leave it to one side", a, [0, 0.3, -24], "right"),
    ],
    marks: [
      { kind: "arrow", from: A(x, [JACK[0], JACK[1] + 7.5, JACK[2]]), to: A(x, [JACK[0], JACK[1] + 1.2, JACK[2]]) },
      { kind: "dot", at: A(x, JACK) },
    ],
  };
}

function roundDip(): SceneDef {
  const d = display({ dipOn: true });
  d.traverse((o) => {
    if (o.name.startsWith("dip_slider")) o.userData.tone = "hot";
  });
  const Y = 4.3; // the display's PCB underside
  // Close on the switch block and the sockets it sits past.
  const fit = ["dip_switch", "header_L", "header_R", "microsd_slot"].map((n) => d.getObjectByName(n)!);
  return {
    root: group(d),
    dir: [0.45, -1.5, 0.9],
    fit,
    pad: 1.02,
    notes: [
      note("DIP switches 1 and 2: slide both to ON", d, [1.35, Y - 1.8, DIP_Z - 1.3], "right", "hot"),
      note("They ship OFF", d, [-1.35, Y - 1.8, DIP_Z + 1.3], "right"),
      note("The XIAO's sockets: once it's on it covers the switches", d, [7.62, 0, 4], "right"),
    ],
    marks: [
      { kind: "arrow", from: A(d, [-2.6, Y - 1.9, DIP_Z - 1.3]), to: A(d, [2.4, Y - 1.9, DIP_Z - 1.3]) },
      { kind: "arrow", from: A(d, [-2.6, Y - 1.9, DIP_Z + 1.3]), to: A(d, [2.4, Y - 1.9, DIP_Z + 1.3]) },
    ],
  };
}

// The Round seen from below: display on top, the XIAO under it, flipped (chip side down).
function roundFromBelow(gap: number, hotSwitch: boolean) {
  const d = display({ dipOn: true });
  const { g: xa, x } = xiaoWithHeaders({ antenna: true });
  xa.rotation.z = Math.PI;
  // Header body against the sockets when gap = 0; pins 8.5 above the board's back.
  xa.position.set(0, -2.5 - gap, HDR_Z);
  if (hotSwitch)
    d.traverse((o) => {
      if (o.name === "power_switch_lever" || o.name === "power_switch") o.userData.tone = "hot";
    });
  const root = group(d, xa);
  const def: SceneDef = { root, dir: [0.7, -1.4, 1.1], pad: 1.05 };
  return { def, d, x };
}

function roundBelow(): SceneDef {
  const { def, d, x } = roundFromBelow(14, false);
  return {
    ...def,
    notes: [
      note("Sockets on the back of the display", d, [7.62, 0, 8], "right"),
      note("Pins go into the sockets", x, [-7.62, -8.4, 5.08], "right"),
      note("USB-C faces out, to the edge", x, [0, T + 1.6, 11], "left", "hot"),
      note("Chip side faces away from the display", x, [-2.5, T + 1.9, -2.4], "left"),
      note("Antenna on its cable, to one side", x, ANT_AT, "right"),
    ],
  };
}

function roundSwitch(): SceneDef {
  const { def, d, x } = roundFromBelow(0, true);
  return {
    ...def,
    notes: [
      note("Slide the power switch to ON, along the edge", d, [-11.5, 3.4, -15.0], "left", "hot"),
      note("XIAO pressed home, no gap", x, [8.9, 0, 0], "right"),
      note("USB-C at the edge", x, [0, T + 1.6, 11], "right"),
      note("Antenna to one side", x, ANT_AT, "right"),
    ],
  };
}

// Turn the finished Round so USB-C leaves to the right of the upright screen.
const DONE_TURN = 2.2;

function roundDone(cableNote = "USB-C to a phone charger", on = true): SceneDef {
  // The dial texture turned back so its text reads level from this camera.
  const d = display({ on, dipOn: true, dialTurn: -1.74 });
  const { g: xa } = xiaoWithHeaders();
  xa.rotation.z = Math.PI;
  xa.position.set(0, -2.5, HDR_Z);
  // USB-C cable in the port: the port mouth is at XIAO z ≈ 11, y = T + 1.58 (flipped: down).
  const cable = usbAt(0, -2.5 - (T + 1.58), HDR_Z + USB_MOUTH_Z - 6.6, [[0, -1.5, 34], [0, -3.5, 46]]);
  const turned = group(d, xa, cable);
  turned.rotation.y = DONE_TURN;
  return {
    root: group(turned),
    dir: [0.5, 1.5, 1.35],
    fit: [d, cable],
    pad: 1.03,
    notes: [
      note("Screen on top", d, [-12, 6.5, -8], "left"),
      note(cableNote, cable, [0, 0, 30], "right"),
    ],
  };
}

// ---------------------------------------------------------------------------------- Simple

// Seen from the USB-C end's opposite side, from above: USB-C at the top, D0–D5 down the left,
// like the board picture on Switches.
const TOP: V3 = [0.12, 1.5, -0.8];

function simpleKitTry(): SceneDef {
  const x = xiao();
  const c = usbAt(0, T + 1.58, 24, [[0, 0, 40], [6, 0, 52]]);
  return {
    root: group(x, c),
    dir: TOP,
    pad: 1.04,
    notes: [balloon(1, "XIAO ESP32-C6", x, [8.9, T, -4], "left"), balloon(2, "USB-C cable that carries data", c, [0, 3, 14], "right")],
    marks: [{ kind: "arrow", from: A(c, [0, 0, -1]), to: A(x, [0, T + 1.58, USB_MOUTH_Z + 1]) }],
  };
}

function simplePlugged(extra: { led?: boolean; boot?: boolean }): SceneDef {
  const x = xiao();
  const c = usbAt(0, T + 1.58, USB_MOUTH_Z - 6.6, extra.boot ? [[0, 0, 30], [4, 0, 38]] : [[0, 0, 34], [6, 0, 46]]);
  const root = group(x, c);
  const notes: Note[] = [];
  const marks: Mark[] = [];
  const fit: THREE.Object3D[] = [x, c];
  if (!extra.led && !extra.boot) {
    notes.push(note("USB-C to your computer", c, [0, 3, 16], "right"));
    notes.push(note("XIAO ESP32-C6", x, [8.9, T, -4], "left"));
  }
  if (extra.led) {
    marks.push({ kind: "glow", at: A(x, LED), r: 18 });
    notes.push(note("Orange LED: shows what the board needs next", x, LED, "right", "hot"));
    notes.push(note("Setup runs in Chrome over this cable", c, [0, 3, 16], "left"));
  }
  if (extra.boot) {
    const b = at(bulb(true), -46, -18, -18);
    b.scale.setScalar(0.5);
    root.add(b);
    fit.push(b);
    marks.push({ kind: "press", at: A(x, BOOT) });
    marks.push({ kind: "glow", at: A(b, [0, 34, 0]), r: 40 });
    notes.push(note("BOOT", x, BOOT, "right", "hot"));
    notes.push(note("The room's lights toggle", b, [-14, 38, 0], "right"));
  }
  return { root, dir: TOP, fit, pad: extra.boot ? 1.12 : 1.08, notes, marks };
}

// Set up over USB, install step: the two buttons by the USB-C socket, numbered as the steps
// beside the picture (hold 1, tap 2).
function simpleButtons(): SceneDef {
  const x = xiao();
  const c = usbAt(0, T + 1.58, USB_MOUTH_Z - 6.6, [[0, 0, 34], [6, 0, 46]]);
  return {
    root: group(x, c),
    dir: TOP,
    fit: [x],
    pad: 1.04,
    // Seen from this side BOOT is right of the socket and RESET left, so their labels go there too.
    notes: [balloon(1, "BOOT", x, BOOT, "right"), balloon(2, "RESET", x, RESET, "left")],
    marks: [
      { kind: "dot", at: A(x, BOOT), tone: "hot" },
      { kind: "dot", at: A(x, RESET), tone: "hot" },
    ],
  };
}

// Set up over USB, pairing step: the Bridge with one short callout, so it fills the frame and the
// label stays readable where the picture is shown small. The hand pressing the link button is a
// drawing laid over the still at `press` (illo.tsx, PRESS_HAND).
function hueBridgePress(): SceneDef {
  const b = hueBridge();
  // Room above the Bridge for the hand: an unseen point the frame takes in.
  const headroom = at(mesh(box(0.01, 0.01, 0.01)), 20, 110, -110);
  headroom.visible = false;
  return {
    root: group(b, headroom),
    dir: [0.3, 1.25, 1.2],
    // The Bridge and the room above it; the cable runs out of the picture.
    fit: [b.getObjectByName("bridge_body")!, headroom],
    pad: 1.06,
    points: { press: A(b, BRIDGE.button) },
    notes: [balloon(1, "Link button", b, [-14, BRIDGE.button[1], 10], "left")],
  };
}

// A panel push button lying on the desk, cap toward +z (the XIAO), lugs toward -z.
// Local → scene: (x, y, z) → (bx + x, AXIS_Y - z, bz + y).
const AXIS_Y = 8;
function lyingButton(bx: number, bz: number, pressed = false) {
  const g = panelButton(pressed);
  g.rotation.x = Math.PI / 2;
  g.position.set(bx, AXIS_Y, bz);
  const lug = (l: V3): V3 => [bx + l[0], AXIS_Y + 0.5, bz + l[1]];
  return { g, a: lug(BUTTON_LUGS.a), b: lug(BUTTON_LUGS.b), cap: [bx, AXIS_Y, bz + (pressed ? 3.1 : 5.5)] as V3 };
}

// A wire from a pad of the XIAO (flat on the desk) out past the board edge, then along `via`.
function fromPad(p: V3, side: 1 | -1, via: V3[], tone: Tone, r = 0.6): THREE.Mesh {
  return wire([[p[0], T + 0.4, p[2]], [p[0] + side * 2, T + 1.1, p[2]], [p[0] + side * 3.5, T + 0.8, p[2]], ...via], tone, r);
}

// Leads from D0 and GND out toward the viewer, to wherever they end.
function leadD0(end: V3): THREE.Mesh {
  const [px, , pz] = PAD(0);
  return wire([[px, T + 0.4, pz], [px + 3, T + 1.5, pz], [px + 9, T, pz - 5], [end[0] + 2, end[1] + 3, end[2] + 12], end], "hot");
}
function leadGnd(end: V3): THREE.Mesh {
  const [gx, , gz] = GND;
  return wire([[gx, T + 0.4, gz], [gx - 3, T + 1.5, gz], [gx - 9, T, gz - 5], [end[0] - 2, end[1] + 3, end[2] + 12], end], "switched");
}
function hotSolder(p: V3) {
  const s = solder(...p);
  s.userData.tone = "hot";
  return s;
}

function simpleKitBox(): SceneDef {
  // Compact: the XIAO on the left, the buttons beside it, the per-input parts under them.
  const x = at(xiao(), 34, 0, 0);
  const b1 = lyingButton(10, 8);
  const b2 = lyingButton(-10, 8);
  const r10 = at(resistor("10k"), -2, 1.2, -18);
  const r1 = at(resistor("1k"), -2, 1.2, -24);
  const cap = ceramicCap(5);
  cap.rotation.x = -Math.PI / 2;
  cap.position.set(-20, 1.3, -24);
  const wires = group(
    wire([[44, 0.6, -32], [20, 0.6, -35], [0, 0.6, -36], [-26, 0.6, -34]], "hot", 0.6),
    wire([[44, 0.6, -38], [18, 0.6, -41], [-2, 0.6, -42], [-28, 0.6, -40]], "switched", 0.6),
  );
  const root = group(x, b1.g, b2.g, r10, r1, cap, wires);
  return {
    root,
    dir: TOP,
    pad: 1.04,
    notes: [
      balloon(1, "XIAO ESP32-C6", x, [8.9, T, 0], "left"),
      balloon(2, "Switches or push buttons", b2.g, [0, 5.5, -4.5], "right"),
      balloon(3, "Hook-up wire", wires, [44, 0.6, -35], "left"),
      balloon(4, "10 kΩ, 1 kΩ, 10 nF per input", root, [-14, 1.2, -21], "right"),
    ],
  };
}

function simpleWires(): SceneDef {
  const x = xiao();
  const root = group(x, leadD0([16, 0, -30]), leadGnd([-16, 0, -30]), hotSolder(PAD(0)), hotSolder(GND));
  return {
    root,
    dir: TOP,
    pad: 1.06,
    notes: [
      note("D0: top pad on the left", x, PAD(0), "left", "hot"),
      note("GND: second pad on the right", x, GND, "right", "hot"),
      note("USB-C at the top", x, [0, T + 3, 11], "right"),
      note("To the switch", root, [16, 0, -30], "left"),
    ],
  };
}

const BZ = -34; // button row, centre of the threaded body's panel face

function oneButton(pressed: boolean, lamp: boolean): SceneDef {
  const x = xiao();
  const btn = lyingButton(0, BZ, pressed);
  const [ax, ay, az] = btn.a, [bx, by, bz] = btn.b;
  const root = group(
    x,
    btn.g,
    fromPad(PAD(0), 1, [[13, 1.5, 3], [13.5, 3, BZ - 8], [12.5, 6, az - 1], [9, ay, az], [ax, ay, az]], "hot"),
    fromPad(GND, -1, [[-13, 1.5, 1], [-13.5, 3, BZ - 8], [-12.5, 6, bz - 1], [-9, by, bz], [bx, by, bz]], "switched"),
    solder(...PAD(0)),
    solder(...GND),
    joint(ax, ay - 0.2, az),
    joint(bx, by - 0.2, bz),
  );
  const notes: Note[] = [];
  const marks: Mark[] = [];
  const fit: THREE.Object3D[] = [x, btn.g];
  if (!lamp) {
    notes.push(note("One wire to each lug, either way round", root, btn.b, "right"));
  } else {
    const b = at(bulb(true), -44, -16, -18);
    b.scale.setScalar(0.5);
    root.add(b);
    fit.push(b);
    marks.push({ kind: "press", at: A(root, btn.cap) });
    marks.push({ kind: "glow", at: A(b, [0, 34, 0]), r: 38 });
    notes.push(note("The lights react", b, [-14, 38, 0], "right"));
  }
  notes.push(note("D0", x, PAD(0), "left", "hot"));
  notes.push(note("GND", x, GND, "right"));
  return { root, dir: TOP, fit, pad: 1.08, notes, marks };
}

// Six buttons in a row, D0 on the left. Each D wire leaves its pad, turns down at its own x,
// runs along its own lane and drops through the gap left of its button to the left lug. The
// right lugs are chained, switch to switch, under the row and back up the right to GND.
function simpleAll(): SceneDef {
  const x = xiao();
  const root = group(x);
  const marks: Mark[] = [];
  const bxs = [0, 1, 2, 3, 4, 5].map((i) => 50 - 20 * i);
  const turn = [19, 17.5, 16, 14.5, 13, 11.8];
  const lane = [-16, -19, -22, -19, -16.5, -14];
  const btns = bxs.map((bx) => lyingButton(bx, BZ));
  btns.forEach((b, i) => {
    root.add(b.g);
    const p = PAD(i), gap = bxs[i] + 10, tx = turn[i], lz = lane[i], dir = gap > tx ? 1 : -1;
    const [ax, ay, az] = b.a;
    root.add(
      fromPad(p, 1, [[tx, 1, p[2] - 1.5], [tx, 1, lz + 1.5], [tx + dir * 1.5, 1, lz], [gap - dir * 1.5, 1, lz], [gap, 1.5, lz - 1.5], [gap, 4, az + 6], [gap - 1.5, 6.5, az], [ax + 4, ay, az], [ax, ay, az]], "hot", 0.5),
      solder(p[0], T, p[2], 0.8),
      joint(ax, ay - 0.2, az, 1),
      joint(b.b[0], b.b[1] - 0.2, b.b[2], 1),
    );
    marks.push({ kind: "badge", at: A(root, [bxs[i], AXIS_Y + 6, BZ - 7]), text: `D${i}`, tone: "hot" });
  });
  // The chain: right lug of each switch to the right lug of the next, dipping under the row.
  const dip = BZ - 26;
  for (let i = 0; i < 5; i++) {
    const [ux, uy, uz] = btns[i].b, [vx] = btns[i + 1].b;
    root.add(wire([[ux, uy, uz], [ux, 5, uz - 3.5], [ux - 2.5, 2, dip], [vx + 2.5, 2, dip], [vx, 5, uz - 3.5], [vx, uy, uz]], "switched", 0.5));
  }
  const [lx, ly, lzz] = btns[5].b;
  root.add(
    wire([[lx, ly, lzz], [lx, 5, lzz - 3.5], [lx - 2.5, 2, dip], [-62, 1.5, dip], [-64, 1, dip + 3], [-64, 1, 2], [-61, 1, GND[2]], [GND[0] - 3.5, T + 0.8, GND[2]], [GND[0] - 2, T + 1.1, GND[2]], [GND[0], T + 0.4, GND[2]]], "switched", 0.5),
    solder(...GND, 0.8),
  );
  return {
    root,
    dir: TOP,
    pad: 1.03,
    notes: [
      note("GND: one wire from switch to switch, then to the board", root, [-10, 2, dip], "right"),
      note("GND", x, GND, "right"),
      note("One wire per pad, to one lug", root, [bxs[0] + 10, 2, -26], "left", "hot"),
    ],
    marks,
  };
}

// Per input, at the board (seen as in simple-wires): the 10 kΩ bridges over the board from the
// D0 pad to the 3V3 pad; the 1 kΩ runs out from the D0 pad to a joint where the switch wire
// starts; the 10 nF stands between that joint and a GND joint beside it. The GND wire comes
// over the USB end from the GND pad to that joint and carries on to the switch.
function simpleRc(): SceneDef {
  const x = xiao();
  const root = group(x);
  const [px, , pz] = PAD(0);
  const Y = T + 0.45;
  // 1 kΩ from the D0 pad out to the left; its far lead ends at the joint N.
  const r1 = at(resistor("1k", 16), px + 8, Y, pz);
  const N: V3 = [px + 16, Y, pz];
  const G: V3 = [N[0] + 3.5, Y, pz];
  // 10 kΩ over the board, D0 to 3V3, body clear of the USB-C receptacle.
  const u = new THREE.Vector3(V33[0] - px, 0, V33[2] - pz).normalize();
  const r10 = resistor("10k", 8);
  r10.rotation.y = Math.atan2(-u.z, u.x) + Math.PI;
  const C: V3 = [0, 6.6, (pz + V33[2]) / 2];
  r10.position.set(...C);
  const e0: V3 = [C[0] - u.x * 4, C[1], C[2] - u.z * 4]; // D0 end
  const e1: V3 = [C[0] + u.x * 4, C[1], C[2] + u.z * 4]; // 3V3 end
  root.add(
    wire([e0, [px - 1.2, 6.2, pz - 0.4], [px, 4.2, pz], [px, T + 0.2, pz], [px, -0.8, pz]], "gold", 0.3),
    wire([e1, [V33[0] + 1.2, 6.2, V33[2] + 0.4], [V33[0], 4.2, V33[2]], [V33[0], T + 0.2, V33[2]], [V33[0], -0.8, V33[2]]], "gold", 0.3),
  );
  // 10 nF standing on its legs over the two joints, disc toward the USB end.
  const cap = ceramicCap(5);
  cap.rotation.x = Math.PI / 2;
  cap.position.set((N[0] + G[0]) / 2, Y, pz + 5);
  // Its legs sit at ±1.25; bend them out to the joints.
  cap.children.slice(1).forEach((c) => (c.visible = false));
  root.add(
    wire([[(N[0] + G[0]) / 2 - 1.25, Y, pz + 4.4], [N[0] + 0.2, Y, pz + 2], N], "gold", 0.25),
    wire([[(N[0] + G[0]) / 2 + 1.25, Y, pz + 4.4], [G[0] - 0.2, Y, pz + 2], G], "gold", 0.25),
  );
  root.add(r1, r10, cap);
  // Switch wire from N; GND wire from its pad, over the USB end, to G and on to the switch.
  const END = -14;
  root.add(wire([N, [N[0] - 0.5, Y - 0.2, pz - 3], [N[0] - 0.5, 0.8, END]], "hot", 0.6));
  root.add(
    fromPad(GND, -1, [[-11.5, 1.5, GND[2] + 3], [-11.5, 2, 15], [-8, 2.5, 25], [G[0] + 4, 2.5, 25], [G[0] + 6, 2, 22], [G[0] + 6, Y, pz + 2], [G[0] + 3, Y, pz], G], "switched", 0.6),
  );
  root.add(wire([G, [G[0] + 0.5, Y - 0.2, pz - 3], [G[0] + 0.5, 0.8, END]], "switched", 0.6));
  root.add(hotSolder(PAD(0)), solder(...V33), solder(...GND), joint(...N, 0.9), joint(...G, 0.9));
  return {
    root,
    dir: TOP,
    pad: 1.04,
    // The values as tags beside each part: callout lines would cross the joints.
    marks: [
      { kind: "badge", at: A(root, [px + 8, Y, pz + 3.8]), text: "1 kΩ", tone: "hot" },
      { kind: "badge", at: A(root, [(N[0] + G[0]) / 2, Y, pz + 12.6]), text: "10 nF", tone: "hot" },
      { kind: "badge", at: A(root, [0, 6.6, 9.8]), text: "10 kΩ", tone: "hot" },
      { kind: "badge", at: A(root, [12.8, T, 3.6]), text: "D0", tone: "hot" },
    ],
    notes: [
      note("To the switch", root, [(N[0] + G[0]) / 2, 0.8, END], "left"),
      note("3V3", x, V33, "right"),
      note("GND", x, GND, "right"),
    ],
  };
}

// Three inputs at once (D0–D2), as in simple-rc. Each 1 kΩ fans out from its pad to its own
// joint, where its switch wire starts; each 10 nF lies below its joint, its other leg soldered to
// a bared spot on the one GND wire. That wire comes from the GND pad over the USB end, runs down
// under the switch wires (they cross over it, insulated) and on to the switches. The three
// 10 kΩ bridge the board side by side; their 3V3 ends are twisted into one joint, and one lead
// goes from there into the 3V3 pad.
function simpleRc3(): SceneDef {
  const x = xiao();
  const root = group(x);
  const Y = T + 0.45, NX = 26, BUS = 36, OUT = 50;
  const nz = [14, 4, -6];
  const marks: Mark[] = [];
  nz.forEach((z, i) => {
    const p = PAD(i), N: V3 = [NX, Y, z];
    // 1 kΩ from the pad to the joint, straight.
    const dx = N[0] - p[0], dz = N[2] - p[2], L = Math.hypot(dx, dz);
    const r1 = resistor("1k", L);
    r1.rotation.y = Math.atan2(-dz, dx);
    r1.position.set((p[0] + N[0]) / 2, Y, (p[2] + N[2]) / 2);
    root.add(r1);
    // 10 nF below the joint, to a bared spot on the GND wire.
    const cz = z - 4.5, cx = 31, G: V3 = [BUS, 0.9, cz];
    const cap = ceramicCap(5);
    cap.rotation.x = -Math.PI / 2;
    cap.position.set(cx, Y, cz + 2.6); // disc centre at (cx, cz)
    cap.children.slice(1).forEach((c) => (c.visible = false));
    root.add(
      cap,
      wire([[cx - 1.4, Y, cz + 2.2], [NX + 1.4, Y, z - 1.2], N], "gold", 0.25),
      wire([[cx + 2.6, Y, cz], [BUS - 1.2, 1.2, cz], G], "gold", 0.25),
      joint(...G, 0.9),
    );
    // Switch wire from the joint out to the left, over the GND wire.
    root.add(wire([N, [NX + 3, Y + 0.3, z], [BUS - 2.5, 2.7, z], [BUS + 2.5, 2.7, z], [BUS + 6, 1.6, z], [OUT, 1.2, z]], "hot", 0.6), joint(...N, 0.9));
    root.add(i === 0 ? hotSolder(p) : solder(...p));
    marks.push({ kind: "badge", at: A(root, [BUS + 8, 2.7, z + 3]), text: `D${i}`, tone: "hot" });
    // 10 kΩ over the board, from the pad toward the 3V3 side.
    const zb = [8.6, 5.6, 2.6][i];
    root.add(at(resistor("10k", 8), 0, 6.6, zb));
    root.add(wire([[4, 6.6, zb], [6.3, 6.3, (zb + p[2]) / 2], [p[0], 4.2, p[2]], [p[0], T + 0.2, p[2]], [p[0], -0.8, p[2]]], "gold", 0.3));
  });
  // The three 3V3 ends into one joint, one lead from it into the 3V3 pad.
  // The joint sits inboard of the pad row, below 3V3, so no lead passes over the GND pad.
  const J: V3 = [-5.2, 6.0, 0.2];
  [8.6, 5.6, 2.6].forEach((zb) => root.add(wire([[-4, 6.6, zb], [-4.8, 6.4, zb - 1], [-5.1, 6.2, (zb + J[2]) / 2], J], "gold", 0.3)));
  root.add(
    joint(...J, 0.9),
    wire([J, [-6.6, 5, 1.2], [V33[0], 3.6, V33[2]], [V33[0], T + 0.2, V33[2]], [V33[0], -0.8, V33[2]]], "gold", 0.3),
    solder(...V33),
  );
  // GND: from its pad over the USB end, down the left under the switch wires, on to the switches.
  root.add(
    fromPad(GND, -1, [[-11.5, 1.5, GND[2] + 3], [-11.5, 2, 18], [-8, 2.5, 24], [BUS - 3, 2, 24], [BUS, 1.2, 21], [BUS, 0.9, nz[2] - 9], [BUS + 3, 0.9, nz[2] - 12], [OUT, 0.9, nz[2] - 12]], "switched", 0.6),
    solder(...GND),
  );
  marks.push(
    { kind: "badge", at: A(root, [15, Y, 13.5]), text: "1 kΩ", tone: "hot" },
    { kind: "badge", at: A(root, [31, Y, nz[2] - 11]), text: "10 nF", tone: "hot" },
    { kind: "badge", at: A(root, [0, 6.6, 12.6]), text: "10 kΩ", tone: "hot" },
  );
  return {
    root,
    dir: TOP,
    pad: 1.04,
    marks,
    notes: [
      note("To the switches", root, [OUT, 1, -4], "left"),
      note("3V3: one lead from the joined 10 kΩ ends", x, V33, "right"),
      note("GND", x, GND, "right"),
    ],
  };
}

// The box open, from the front: the XIAO taped to the floor, the USB-C plug out through a slot
// in the right wall; the lid hinged back behind it, inside face toward us, the buttons' lugs
// wired down to the XIAO. (Box camera: +x is to the right.)
function simpleBox(): SceneDef {
  const W = 50, D = 34, H = 22, t = 2;
  const usbY = t + T + 1.58;
  const wallR = plate(H + t, D + 2 * t, t, [], [[-(usbY - (H + t) / 2), 0, 6.2, 10.6]]);
  wallR.rotation.z = -Math.PI / 2; // plate x (height) → -y, thickness → +x
  wallR.position.set(W / 2, (H + t) / 2, 0);
  const bx = group(
    at(mesh(box(W, t, D)), 0, t / 2, 0),
    at(mesh(box(t, H + t, D + 2 * t)), -(W + t) / 2, (H + t) / 2, 0),
    at(mesh(box(W, H + t, t)), 0, (H + t) / 2, -(D + t) / 2),
    at(mesh(box(W, H + t, t)), 0, (H + t) / 2, (D + t) / 2),
    wallR,
  );

  // XIAO, USB-C toward the right wall, its mouth 5 mm inside it. Local (x, y, z) → (XX + z, t + y, -x).
  const XX = W / 2 - 5 - USB_MOUTH_Z;
  const x = at(xiao(), XX, t, 0);
  x.rotation.y = Math.PI / 2;
  const onX = (p: V3): V3 => [XX + p[2], t + p[1], -p[0]];
  const cable = usbCable([[0, 0, 26], [0, -usbY + 1.2, 38], [0, -usbY + 1.2, 52]]);
  cable.rotation.y = Math.PI / 2;
  cable.position.set(XX + USB_MOUTH_Z - 6.6, usbY, 0);

  // Lid hinged up behind the back wall: inside face toward +z at z = LZ.
  const LT = 2, LW = W + 2 * t + 2, LH = 40, LZ = -D / 2 - t, LY = H + t + LH / 2;
  const lxs = [14, 0, -14]; // D0, D1, D2
  const lid = plate(LW, LH, LT, lxs.map((lx) => [lx, 0, 6.1] as [number, number, number]));
  lid.rotation.x = -Math.PI / 2; // plate z → y, thickness → -z
  lid.position.set(0, LY, LZ);
  const btns = lxs.map((lx) => {
    const g = panelButton();
    g.rotation.x = -Math.PI / 2; // cap → -z (the outside), lugs → +z (toward us)
    g.position.set(lx, LY, LZ - LT);
    // Local (x, y, z) → (lx + x, LY + z, LZ - LT - y).
    const lug = (l: V3): V3 => [lx + l[0], LY + 0.6, LZ - LT - l[1]];
    return { g, a: lug(BUTTON_LUGS.a), b: lug(BUTTON_LUGS.b) };
  });

  const root = group(bx, x, cable, lid, ...btns.map((b) => b.g));
  const turnY = [30, 24, 16];
  btns.forEach((b, i) => {
    const p = onX(PAD(i));
    const [ax, ay, az] = b.a;
    root.add(
      // Down at its own x, then over to its pad: D2 runs lowest, so no wire crosses another.
      wire([[ax, ay, az], [ax, ay - 2, az - 1], [ax, turnY[i] + 3, -10.5], [ax + 1.5, turnY[i], -11], [p[0], 8, -11], [p[0], T + t + 1.2, p[2] - 1.8], [p[0], T + t + 0.4, p[2]]], "hot", 0.45),
      solder(p[0], p[1], p[2], 0.8),
      joint(ax, ay - 0.1, az, 0.9),
      joint(b.b[0], b.b[1] - 0.1, b.b[2], 0.9),
    );
  });
  // The other lugs chained over the top, then down the left to GND (front edge of the XIAO).
  for (let i = 0; i < 2; i++) {
    const [ux, uy, uz] = btns[i].b, [vx] = btns[i + 1].b;
    root.add(wire([[ux, uy, uz], [ux, uy + 2.5, uz - 1], [ux - 3, uy + 5, uz - 2.5], [vx + 3, uy + 5, uz - 2.5], [vx, uy + 2.5, uz - 1], [vx, uy, uz]], "switched", 0.45));
  }
  const [gx, gy, gz] = btns[2].b, gp = onX(GND);
  root.add(
    wire([[gx, gy, gz], [gx - 1, gy - 2.5, gz + 2], [-W / 2 + 5, H, gz + 6], [-W / 2 + 6, 6, 8], [XX - 12.5, 3, gp[2] + 4], [gp[0] - 2, 3.6, gp[2] + 3.5], [gp[0], T + t + 1.2, gp[2] + 1.8], [gp[0], T + t + 0.4, gp[2]]], "switched", 0.45),
    solder(gp[0], gp[1], gp[2], 0.8),
  );
  return {
    root,
    dir: [0.3, 2.6, 1.3],
    pad: 1.03,
    notes: [
      note("Lid: the buttons' lugs face in", lid, [-LW / 2 + 3, 0, -LH / 2 + 6], "left"),
      note("One lug to D0, D1, D2; the others chained to GND", root, [btns[1].b[0], btns[1].b[1] + 5, btns[1].b[2] - 2.5], "right"),
      note("XIAO on double-sided tape", x, [-4, T + 1.9, -3], "left"),
      note("USB-C out through a slot in the wall", cable, [0, 2.6, 16], "right", "hot"),
    ],
  };
}

// ---------------------------------------------------------------------------------- In the wall

// The v2 board in its box (hue-simple-switch/hardware/v2-fit), in the board frame (parts.ts
// v2Board): XIAO side up, USB-C and J2's wires toward +x, L and N at the -x end.
function boardBox(opts: { cap?: boolean; tape?: boolean; lift?: number; wires?: "closed" | "open" | "none"; along?: number; tails?: number; xiaoIn?: boolean } = {}) {
  const { cap = true, tape = true, lift = 0, wires = "closed", along, tails, xiaoIn = true } = opts;
  const x = xiaoIn ? xiao() : null;
  const b = v2Board({ xiao: x, lift, wires, along, tails });
  const enc = v2Enclosure();
  const g = group(b.root, enc.tray);
  if (cap) g.add(enc.cap);
  if (tape) g.add(enc.tape);
  return { g, b, x, ...enc };
}

// Where a point local to `o` is, in the coordinates of `root` (any depth below it).
function inRoot(root: THREE.Object3D, o: THREE.Object3D, p: V3): V3 {
  root.updateMatrixWorld(true);
  const v = o.localToWorld(new THREE.Vector3(...p));
  const r = root.worldToLocal(v);
  return [r.x, r.y, r.z];
}

const BOX_DIR: V3 = [0.5, 0.85, 1.25];

function wallBoard(): SceneDef {
  const { g, b, x, cap, tray } = boardBox({ tape: false, wires: "none", tails: 5 });
  // Exploded along the assembly axis: the cap goes straight down onto the board, the tray up.
  cap.position.y = 26;
  tray.position.y = -26;
  return {
    root: g,
    dir: BOX_DIR,
    pad: 1.04,
    notes: [
      note("Cap: a wall through the slot keeps mains and 3.3 V apart", cap, [-6.2, V2_BOX.top, V2_BOX.z1], "left"),
      note("L and N: soldered wires", b.root, [-16.6, 0.6, 8.0], "left"),
      note("Power module under the board", b.ps1, [-8, -4, 10], "left"),
      note("XIAO in sockets, USB-C at this end", x!, [0, 3.4, 9], "right", "hot"),
      note("J2: D0–D5 and GND, crimped", b.j2, [0, 8.6, 9.3], "right"),
      note("Tray. Closed and taped: 38.3 × 24.05 × 35.5 mm", tray, [12, -10, V2_BOX.z1], "right"),
    ],
  };
}

function wallJ2(): SceneDef {
  const { g, b, x } = boardBox({ cap: false, tape: false, lift: 18, wires: "open", along: 10, tails: 6 });
  return {
    root: g,
    dir: BOX_DIR,
    pad: 1.04,
    notes: [
      note("XIAO out: crimp the wires and plug them into J2 first", b.j2, [0, 8.6, 9.3], "left", "hot"),
      note("Pins 1–6: D0–D5. Pin 7: GND", b.j2, [0, 4, 9.6], "left"),
      note("L and N, in the tray's grooves", b.root, b.pts.L, "left"),
      note("Then the XIAO, USB-C toward the wires", x!, [0, 3.4, 9], "right"),
      note("Wires under the XIAO, out at the USB end", b.root, b.pts.J1, "right"),
    ],
    marks: [{ kind: "arrow", from: A(b.root, [6.58, 26, 9]), to: A(b.root, [6.58, 13.2, 9]), tone: "hot" }],
  };
}

// The closed, taped box seen from its RV1 side, the USB end toward the camera.
const TAPED_DIR: V3 = [0.85, 0.42, -1.0];

function wallTape(): SceneDef {
  const { g, b, tape } = boardBox({ along: 16, tails: 16 });
  return {
    root: g,
    dir: TAPED_DIR,
    pad: 1.04,
    notes: [
      note("Tape, about 19 mm, three turns", tape, [-4, 6, V2_BOX.z0 - 0.2], "left"),
      note("And about 8 mm below it", tape, [-4, -13.5, V2_BOX.z0 - 0.2], "left"),
      note("L and N tails", b.root, b.pts.L, "left"),
      note("Here the tape is the only cover over a mains part", b.root, [-12.85, 2.5, V2_BOX.z0 - 0.2], "right", "danger"),
      note("Switch wires out of the slot, folded down under the tape", b.root, [19.9, -4, -0.8], "right"),
    ],
  };
}

function wallUsb(): SceneDef {
  const { g, b } = boardBox({ along: 16, tails: 16 });
  const cable = usbCable([[0, 0, 34], [-10, 0, 48]]);
  cable.rotation.y = Math.PI / 2;
  cable.position.set(...b.pts.usb);
  g.add(cable);
  const mid: V3 = [(b.pts.L[0] + b.pts.N[0]) / 2, b.pts.L[1] - 2, (b.pts.L[2] + b.pts.N[2]) / 2];
  return {
    root: g,
    dir: TAPED_DIR,
    fit: [g],
    pad: 1.04,
    notes: [
      note("USB-C through the slot: install, Wi-Fi, pairing, inputs", cable, [0, 3, 16], "right", "hot"),
      note("L and N on nothing", b.root, b.pts.L, "left", "danger"),
    ],
    marks: [{ kind: "cross", at: A(b.root, mid) }],
  };
}

function wallBreaker(): SceneDef {
  const root = group();
  const rail = at(mesh(new THREE.BoxGeometry(110, 8, 4)), 0, 0, -46);
  root.add(rail);
  const bs = [-36, -18, 0, 18, 36].map((x, i) => at(breaker(i !== 2), x, 0, 0));
  root.add(...bs);
  // The tester the electrician takes to the box, in front of the panel: a multimeter on AC volts.
  const tester = at(multimeter(), 150, -30, 0);
  root.add(tester);
  return {
    root,
    dir: [0.35, 0.35, 1.3],
    pad: 1.1,
    notes: [
      note("This circuit's breaker: OFF", bs[2], [0, -7, 24], "left", "danger"),
      note("Then check at the box with a tester on AC volts", tester, [0, 44, 17], "right"),
    ],
  };
}

type WallOpts = {
  /** Old wiring: live through each switch to its lamp. */
  before?: boolean;
  /** The lamps' switched lives joined to the permanent live. */
  lampJoined?: boolean;
  /**
   * The board's taped box. "out": held in front of the wall box while it's wired. "plate":
   * behind the plate's free middle position, between the two switch modules.
   */
  board?: "out" | "plate";
  switchWires?: boolean;
  mains?: boolean;
  /** The plate fixed on the wall box instead of pulled out in front. */
  mounted?: boolean;
  lit?: boolean;
  /** Draw the lamps at the end of their cable. */
  lamp?: boolean;
};

// A cutaway wall box (right side and top open) for an upright 3-module plate, seen from the front
// right, above. The plate is pulled out to the front left and turned round, so its two switch
// modules' terminals face us. Lever connectors lie in the box with their openings toward the
// front. The board's taped box goes behind the plate's middle position: XIAO toward the plate,
// its J2 end to the right. While it's wired it's held out in front of the box, roof up.
function wallScene(o: WallOpts) {
  const root = group();
  root.add(wallBox());
  const { root: plate, modules } = wallPlate();
  if (!o.mounted) {
    plate.position.set(-64, -18, 44);
    plate.rotation.y = -2.5;
  }
  root.add(plate);
  const [modA, modB] = modules;
  const S = (obj: THREE.Object3D, p: V3) => inRoot(root, obj, p);

  // Two pendant lamps on one cable, only where the step is about them.
  const withLamp = Boolean(o.lamp);
  const lamps = [64, 94].map((x) => {
    const l = at(bulb(Boolean(o.lit)), x, 50, -30);
    l.scale.setScalar(0.75);
    l.rotation.z = Math.PI;
    return l;
  });
  if (withLamp) root.add(...lamps);

  const w = (pts: V3[], tone: Tone, r = 0.9) => root.add(wire(pts, tone, r));
  // Two cables in through the top, near the front: the supply, and the one to the lamps.
  const CZ = -12;
  const TOP = WALL_IN.h / 2 + 6;
  const sup: V3 = [-14, TOP, CZ], lampC: V3 = [6, TOP, CZ];
  root.add(wire([[sup[0], TOP + 18, CZ], [sup[0], TOP, CZ]], "switched", 3.2));
  const lampUp: V3[] = withLamp
    ? [[lampC[0], TOP + 14, CZ], [22, TOP + 22, CZ - 8], [64, TOP + 20, -30], [64, 50.5, -30]]
    : [[lampC[0], TOP + 18, CZ]];
  root.add(wire([[lampC[0], TOP, CZ], ...lampUp], "switched", 3.2));
  if (withLamp) root.add(wire([[64, TOP + 20, -30], [80, TOP + 21, -30], [94, TOP + 20, -30], [94, 50.5, -30]], "switched", 2.4));
  // Conductor ends at each cable's mouth: supply L, N, E; lamps SL1, SL2, N, E.
  const c = (cable: V3, dx: number): V3 => [cable[0] + dx, cable[1] - 0.5, cable[2]];
  const supL = c(sup, -2.4), supN = c(sup, 0), supE = c(sup, 2.4);
  const sl1 = c(lampC, -3.3), sl2 = c(lampC, -1.1), lampN = c(lampC, 1.1), lampE = c(lampC, 3.3);

  // Lever connectors, openings toward the front. Mains ones on the box's floor, earth up top.
  const lever = (n: number, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const cn = at(leverConnector(n), x, y, z);
    cn.rotation.y = Math.PI / 2;
    parent.add(cn);
    return cn;
  };
  const FLOOR = -WALL_IN.h / 2;
  const nN = o.mains ? 3 : 2, nL = o.mains ? 4 : 3;
  const nConn = lever(nN, 13, FLOOR, -30);
  const eConn = lever(2, -13, 36, -30);
  const lConn = o.lampJoined ? lever(nL, -11, FLOOR, -30) : null;
  const lv = (cn: THREE.Object3D, n: number, i: number, d: number) => S(cn, leverEntry(n, i, d));
  const intoLever = (cn: THREE.Object3D, n: number, i: number): V3[] => [lv(cn, n, i, 10), lv(cn, n, i, 3), lv(cn, n, i, 0)];
  // Down from a cable's mouth into a connector, round the front of the box's inside.
  const down = (from: V3, cn: THREE.Object3D, n: number, i: number, sx: number): V3[] => {
    const a = lv(cn, n, i, 10);
    // Down the box behind the switch modules (z -41), so a mounted plate's modules stay clear.
    return [from, [from[0], from[1] - 6, from[2] - 6], [sx, from[1] - 14, -41], [sx, a[1] + 8, -41], [a[0], a[1] + 7, -10], ...intoLever(cn, n, i)];
  };
  w(down(supN, nConn, nN, 0, 20), "neutral");
  w(down(lampN, nConn, nN, 1, 22), "neutral");
  w([supE, [supE[0], supE[1] - 5, supE[2] - 2], ...intoLever(eConn, 2, 0).map((p, i) => (i ? p : [p[0], p[1] + 3, p[2] + 2] as V3))], "earth");
  w([lampE, [lampE[0] - 3, lampE[1] - 4, lampE[2]], [lampE[0] - 12, lampE[1] - 6, -16], ...intoLever(eConn, 2, 1)], "earth");

  // Into a module's terminal (from outside), or out of it.
  // Out to plate z -40, behind the terminals and every module body (z -31 and up).
  const reach = 9;
  const intoMod = (m: THREE.Object3D, t: "a" | "b"): V3[] => [S(m, moduleOut(t, reach)), S(m, moduleOut(t, 3)), S(m, MODULE[t])];
  // Over the box's front top edge, toward the pulled-out plate.
  const overTop = (from: V3, dx: number): V3[] => [from, [from[0] + dx, from[1] + 4, from[2] + 6], [from[0] + dx, from[1] + 6, 8]];
  // Wires reach the modules' terminals from behind the plate: round its edge that faces the box
  // (plate x -36), never through it. A point just outside that edge, behind the plate, at height y.
  const edge = (y: number, z = -34): V3 => S(plate, [-46, y, z]);

  if (o.before) {
    w([...overTop(supL, -4), edge(36, -28), ...intoMod(modA, "a")], "live");
    // The feed loops on to the second switch.
    w([...intoMod(modA, "a").reverse(), S(modA, [-16, -12, -38]), ...intoMod(modB, "a")], "live");
    w([...overTop(sl1, -6), edge(30), S(plate, [0, 32, -42]), ...intoMod(modA, "b")], "switched");
    w([...overTop(sl2, -8), edge(-10), S(plate, [0, -12, -42]), ...intoMod(modB, "b")], "switched");
  } else if (lConn) {
    w(down(supL, lConn, nL, 0, -22), "live");
    w(down(sl1, lConn, nL, 1, -20), "switched");
    w(down(sl2, lConn, nL, 2, -18), "switched");
  }

  // The board's taped box.
  let bb: ReturnType<typeof boardBox> | null = null;
  if (o.board) {
    // Behind the plate the tails stay short: the wall box's back is at z -45.
    bb = o.board === "plate" ? boardBox({ along: 2, tails: 2 }) : boardBox({ along: 4, tails: 4 });
    if (o.board === "plate") {
      // Plate frame: board x along x, its roof toward the plate (+z), KiCad y down the wall (-y).
      bb.g.setRotationFromMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0)));
      bb.g.position.set(0, PLATE_POS[1], -1 - V2_BOX.top);
      plate.add(bb.g);
    } else {
      bb.g.position.set(...BOARD_OUT);
      root.add(bb.g);
    }
  }
  const bp = (k: string) => S(bb!.b.root, bb!.b.pts[k]);
  // A point `d` mm on from a tail's end, along the way it leaves.
  const bOut = (k: string, d: number): V3 => {
    const e = bb!.b.pts[k], u = bb!.b.out[k];
    return S(bb!.b.root, [e[0] + u[0] * d, e[1] + u[1] * d, e[2] + u[2] * d]);
  };

  // The switch wires: D0 and D1 to one terminal of each switch, GND to the other terminal of the
  // first, and a jumper on to the second, as the live was looped before. Every run stays behind
  // the modules (plate z -40) and, with the plate out, goes round its edge that faces the box.
  if (bb && o.switchWires) {
    const sig = (pts: V3[], pin = 1) => w(pts, J2_TONE[pin], 0.65);
    const from = (k: string): V3[] => [bp(k), bOut(k, o.board === "plate" ? 2 : 6)];
    if (o.board === "out") {
      // Under the held box and round its far end, then up to the plate's edge.
      const under = (dz: number): V3[] => [B(-14, -36, dz), B(-34, -34, dz)];
      sig([...from("J1"), ...under(-6), edge(12, -40), ...intoMod(modA, "a")]);
      sig([...from("J2"), ...under(-4), edge(-30, -40), ...intoMod(modB, "a")], 2);
      sig([...from("J7"), ...under(-2), edge(30, -42), S(plate, [0, 34, -42]), ...intoMod(modA, "b")], 7);
    } else {
      sig([...from("J1"), S(plate, [-2, 10, -41]), ...intoMod(modA, "a")]);
      sig([...from("J2"), S(plate, [-2, -10, -41]), ...intoMod(modB, "a")], 2);
      sig([...from("J7"), S(plate, [14, 10, -42]), ...intoMod(modA, "b")], 7);
    }
    sig([...intoMod(modA, "b").reverse(), S(plate, [16, 0, -43]), ...intoMod(modB, "b")], 7);
  }
  // What each switch terminal takes, labelled where its wire goes in.
  const pinLabels: Mark[] =
    bb && o.switchWires && !o.mounted
      ? [
          { kind: "badge", at: A(modA, moduleOut("a", 5)), text: "D0", tone: "hot" },
          { kind: "badge", at: A(modB, moduleOut("a", 5)), text: "D1", tone: "hot" },
          { kind: "badge", at: A(modA, moduleOut("b", 5)), text: "GND", tone: "hot" },
          { kind: "badge", at: A(modB, moduleOut("b", 5)), text: "GND", tone: "hot" },
        ]
      : [];
  if (bb && o.mains && lConn) {
    const into = (k: "L" | "N", cn: THREE.Object3D, n: number, i: number, tone: Tone) => {
      const a = lv(cn, n, i, 10);
      // Behind the plate: back under the lower module, over its connector, to the front of it.
      // Held out: round the box's far end, up in front of the wall box, down into the connector.
      const via: V3[] =
        o.board === "plate"
          ? [[a[0], a[1] + 7, -41], [a[0], a[1] + 7, -12]]
          : [B(-30, -26, k === "L" ? 8 : 3), [a[0], a[1] + 12, 8]];
      w([bp(k), bOut(k, 3), ...via, ...intoLever(cn, n, i)], tone);
    };
    into("L", lConn, nL, 3, "live");
    into("N", nConn, nN, 2, "neutral");
  }
  return { root, plate, modA, modB, lamps, nConn, eConn, lConn, bb, S, pinLabels };
}

// The taped box held out in front of the wall box while it's wired (scene mm), roof up.
const BOARD_OUT: V3 = [24, -78, 46];
const B = (dx: number, dy: number, dz: number): V3 => [BOARD_OUT[0] + dx, BOARD_OUT[1] + dy, BOARD_OUT[2] + dz];

const WALL_DIR: V3 = [0.85, 0.8, 1.0];
// Narrow callout columns, so the box gets the width.
const WALL_WRAP = 12;

function wallBefore(labels: boolean): SceneDef {
  const s = wallScene({ before: true, lamp: !labels });
  const notes: Note[] = labels
    ? [
        note("Permanent live (L)", s.modA, MODULE.a, "right"),
        note("Switched lives, to the lamps", s.modB, MODULE.b, "right"),
        note("Neutrals (N), joined", s.nConn, [0, 8, 0], "right"),
        note("Earths, joined", s.eConn, [0, 8, 0], "right"),
        note("Plate with two switches, pulled out", s.plate, [0, -60, 3], "left"),
      ]
    : [
        note("Live runs through each switch", s.plate, [0, -60, 3], "left"),
        note("Switch off, lamp off", s.lamps[0], [14, 36, 0], "right"),
      ];
  return { root: s.root, dir: WALL_DIR, wrap: WALL_WRAP, pad: 1.03, notes };
}

function wallLamp(): SceneDef {
  const s = wallScene({ lampJoined: true, lamp: true });
  return {
    root: s.root,
    dir: WALL_DIR,
    wrap: WALL_WRAP,
    pad: 1.03,
    notes: [
      note("Lamps' lives joined to L", s.lConn!, [0, 10, 0], "right", "hot"),
      note("The lamps stay powered", s.lamps[1], [14, 36, 0], "right"),
      note("Switches now free", s.plate, [0, -60, 3], "left"),
    ],
    marks: (["a", "b"] as const).flatMap((t) => [s.modA, s.modB].map((m) => ({ kind: "cross" as const, at: A(m, MODULE[t]) }))),
  };
}

function wallOffMains(): SceneDef {
  const s = wallScene({ lampJoined: true });
  return {
    root: s.root,
    dir: WALL_DIR,
    wrap: WALL_WRAP,
    pad: 1.03,
    notes: [note("Off mains at both ends", s.plate, [0, -60, 3], "left", "danger")],
    marks: [{ kind: "badge", at: A(s.plate, [0, 0, -34]), text: "No L, no N", tone: "danger" }],
  };
}

function wallSwitches(): SceneDef {
  const s = wallScene({ lampJoined: true, board: "out", switchWires: true });
  return {
    root: s.root,
    dir: WALL_DIR,
    wrap: WALL_WRAP,
    pad: 1.03,
    marks: s.pinLabels,
    notes: [
      note("D0 to one terminal of the first switch", s.modA, MODULE.a, "left"),
      note("D1 to the second", s.modB, MODULE.a, "left"),
      note("GND to the other terminal, then a jumper to the second", s.modA, MODULE.b, "left"),
      note("Violet, pink, grey: 3.3 V only", s.root, B(26, -8, 0), "right"),
      note("The taped box", s.bb!.g, [0, V2_BOX.top, 0], "right"),
    ],
  };
}

function wallMains(): SceneDef {
  const s = wallScene({ lampJoined: true, board: "out", switchWires: true, mains: true });
  return {
    root: s.root,
    dir: WALL_DIR,
    wrap: WALL_WRAP,
    pad: 1.03,
    marks: s.pinLabels,
    notes: [
      note("L tail to the permanent live", s.lConn!, [0, 10, 0], "right", "hot"),
      note("N tail to the neutrals", s.nConn, [0, 10, 0], "right", "hot"),
      note("Earth stays with earths", s.eConn, [0, 8, 0], "right"),
    ],
  };
}

/** The finished wiring, the box behind the plate and the plate still out: fit, check, and "after". */
function wallDone(kind: "fit" | "check" | "after"): SceneDef {
  const s = wallScene({ lampJoined: true, board: "plate", switchWires: true, mains: true });
  // A point on the D0 wire, near the module.
  const sw = s.S(s.modA, moduleOut("a", 9));
  const box = s.S(s.bb!.g, [0, V2_BOX.floor, V2_BOX.z0]);
  const notes: Note[] =
    kind === "fit"
      ? [
          note("The taped box between the two switches, behind the middle position", s.bb!.g, [0, V2_BOX.floor, 0], "right", "hot"),
          note("Its wires fold into the box", s.root, s.S(s.bb!.b.root, s.bb!.b.pts.L), "right"),
        ]
      : kind === "check"
        ? [
            note("No switch wire touches L or N", s.root, sw, "right", "ok"),
            note("Mains only into L and N", s.lConn!, [0, 10, 0], "right"),
          ]
        : [
            note("Lamps' lives joined to L", s.lConn!, [0, 10, 0], "right", "hot"),
            note("Board on L and N only", s.root, box, "right"),
            note("Switch wires: 3.3 V only", s.root, sw, "right"),
          ];
  const marks: Mark[] = [...s.pinLabels, ...(kind === "check" ? [{ kind: "badge" as const, at: A(s.root, [sw[0], sw[1] - 16, sw[2]]), text: "Checked", tone: "ok" as const }] : [])];
  return { root: s.root, dir: WALL_DIR, wrap: WALL_WRAP, pad: 1.03, notes, marks };
}

function wallOn(): SceneDef {
  const s = wallScene({ lampJoined: true, board: "plate", switchWires: true, mains: true, mounted: true, lit: true, lamp: true });
  return {
    root: s.root,
    dir: WALL_DIR,
    wrap: WALL_WRAP,
    pad: 1.03,
    notes: [
      note("Plate back in", s.modA, [0, 9, 4], "left"),
      note("Press: the lamp reacts", s.lamps[0], [14, 36, 0], "right", "ok"),
    ],
    marks: [{ kind: "glow", at: A(s.lamps[0], [0, 34, 0]), r: 34 }],
  };
}

/**
 * The whole XIAO, seen as in the Switches board picture (USB-C at the top), for the status LED:
 * no callouts; the page draws the blinking LED over the reported `led` point. (A crop around the
 * LED alone read as loose outlines: the board's edges are what make it the XIAO.)
 */
export function ledCloseup(): SceneDef {
  const x = xiao();
  return { root: group(x), dir: TOP, pad: 1.02, points: { led: A(x, LED) } };
}

export function buildScene(id: IlloId): SceneDef {
  switch (id) {
    case "round-kit":
      return roundKit();
    case "round-headers":
      return roundHeaders();
    case "round-antenna":
      return roundAntenna();
    case "round-dip":
      return roundDip();
    case "round-below":
      return roundBelow();
    case "round-switch":
      return roundSwitch();
    case "round-done":
      return roundDone();
    case "round-plug":
      // Not set up yet: the screen is off.
      return roundDone("USB-C to this computer", false);
    case "simple-kit-try":
      return simpleKitTry();
    case "simple-plug":
      return simplePlugged({});
    case "simple-led":
      return simplePlugged({ led: true });
    case "simple-boot":
      return simplePlugged({ boot: true });
    case "simple-buttons":
      return simpleButtons();
    case "hue-bridge":
      return hueBridgePress();
    case "simple-kit-box":
      return simpleKitBox();
    case "simple-wires":
      return simpleWires();
    case "simple-switch":
      return oneButton(false, false);
    case "simple-test":
      return oneButton(true, true);
    case "simple-all":
      return simpleAll();
    case "simple-rc":
      return simpleRc();
    case "simple-rc3":
      return simpleRc3();
    case "simple-box":
      return simpleBox();
    case "wall-board":
      return wallBoard();
    case "wall-j2":
      return wallJ2();
    case "wall-tape":
      return wallTape();
    case "wall-usb":
      return wallUsb();
    case "wall-breaker":
      return wallBreaker();
    case "wall-before":
      return wallBefore(false);
    case "wall-identify":
      return wallBefore(true);
    case "wall-lamp":
      return wallLamp();
    case "wall-offmains":
      return wallOffMains();
    case "wall-switches":
      return wallSwitches();
    case "wall-mains":
      return wallMains();
    case "wall-fit":
      return wallDone("fit");
    case "wall-check":
      return wallDone("check");
    case "wall-after":
      return wallDone("after");
    case "wall-on":
      return wallOn();
  }
}
