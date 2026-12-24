import type { ConfigStatus } from "@/lib/config-sync";
import type { WifiSignal } from "@/lib/wifi-signal";

export type ChannelKind = "maintained" | "momentary";
/** What a wall switch's lever does: set on/off by position, or toggle on each flip. */
export type SimpleFlip = "set" | "toggle";
export type ChannelEvent = "on" | "off" | "double_click" | "short";
export type HueAction = "on" | "off" | "recall_scene" | "toggle";
export type TargetRtype = "light" | "grouped_light" | "scene";

/** A pin the Simple firmware registered. `kind` is only sent by firmware < 0.3.0 and is ignored. */
export type Channel = {
  id: string;
  gpio: number;
  label: string;
  kind?: ChannelKind;
};

export type Light = {
  id: string;
  name: string;
  on?: boolean;
  caps?: string[];
};

export type Room = {
  id: string;
  name: string;
  grouped_light_id?: string | null;
  light_ids?: string[];
  rtype?: "room" | "zone";
};

export type Scene = {
  id: string;
  name: string;
  group_rtype: string;
  group_rid: string;
};

export type RecipeTarget = {
  rtype: TargetRtype;
  rid: string;
};

export type Recipe = {
  channelId: string;
  event: ChannelEvent;
  action: HueAction;
  target: RecipeTarget;
};

export type SimpleEvent = "on" | "off" | "double_click" | "short" | "hold";

/** What a push-button double-click or hold does. `dim` is hold only (docs/archive/specs/simple-hold-dim.md). */
export type SimpleGesture =
  | { action: "on" | "off" | "toggle" | "dim"; target: RecipeTarget }
  | { action: "recall_scene"; targets: SceneListItem[] };

/** What the user configures per Simple channel (docs/archive/specs/simple-channel-types.md). */
export type SimpleChannelConfig = {
  id: string;
  kind: ChannelKind;
  group: PageGroup;
  /** `light` or `grouped_light` inside the group. */
  target: RecipeTarget;
  /** Each flip toggles, or the lever sets on/off (maintained only; always "set" on momentary). */
  flip: SimpleFlip;
  /** Double-click scene list (maintained only). */
  scenes: SceneListItem[];
  /** Double-click (momentary only). */
  double: SimpleGesture | null;
  /** Hold (momentary only). On BOOT, null = re-pair with the Bridge. */
  hold: SimpleGesture | null;
  /** Name the user gives the switch; console only, never sent to the board. */
  label: string | null;
};

export type SimpleRecipe = {
  channelId: string;
  event: SimpleEvent;
  action: HueAction | "dim";
  target?: RecipeTarget;
  targets?: SceneListItem[];
};

export type SwitchProduct = "simple" | "round";
export type PageSwipeAxis = "horizontal" | "vertical";

/** How a Round page is drawn and touched (docs/round-pages.md, Page face). */
export type PageFace = "classic" | "fill";
/**
 * A page has `short`, or `left` and `right` (two lights, docs/round-pages.md §8.3); `double_click`
 * is optional on both.
 */
export type RoundEvent = "short" | "double_click" | "left" | "right";

/** How a Round's poll writes a two-light page: `new` (left, right) from Round 0.17.0, else `old`. */
export type RecipeShape = "old" | "new";

export type PageGroup = {
  rtype: "room" | "zone";
  rid: string;
  groupedLightRid: string;
};

export type DimSet =
  | { mode: "group"; rid: string }
  | { mode: "lights"; rids: string[] };

export type SceneListItem = {
  rtype: "scene";
  rid: string;
  name: string;
};

/** One light of a two-light double tap. */
export type LightListItem = {
  rtype: "light";
  rid: string;
};

export type SwitchPage = {
  id: string;
  name: string;
  sortOrder: number;
  theme: string;
  face: PageFace;
  group: PageGroup | null;
  dim: DimSet | null;
};

export type RoundRecipe = {
  pageId: string;
  event: RoundEvent;
  action: HueAction;
  target?: RecipeTarget;
  /** Scenes for `recall_scene`; the page's two lights for `on` / `off` / `toggle` of its double tap. */
  targets?: (SceneListItem | LightListItem)[];
};

export type TopologySnapshot = {
  receivedAt: string;
  bridgeid: string;
  bridgeIp?: string;
  source?: string;
  lights: Light[];
  rooms: Room[];
  scenes: Scene[];
};

export type ApiKeyPublic = {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  /** Switch most recently seen with this key (register or config poll). */
  last_switch_mac: string | null;
  last_switch_label: string | null;
  last_switch_bridgeid: string | null;
};

export type SwitchPublic = {
  mac: string;
  label: string | null;
  firmware: string | null;
  bridgeid: string;
  bridge_ip: string | null;
  channels: Channel[];
  rev: number;
  last_seen_at: string | null;
  product: SwitchProduct;
  pageSwipeAxis: PageSwipeAxis;
  screenTimeoutSec: number;
  /** Revision the switch last reported from NVS; null when its firmware does not report it. */
  applied_rev: number | null;
  config_status: ConfigStatus;
  /** When `rev` last changed (the save a pending switch has not picked up yet). */
  rev_changed_at: string | null;
  /** When the switch is next expected to poll. */
  next_poll_at: string | null;
  /** When a poll or register last reported `firmware` (docs/archive/specs/ota.md §3). */
  firmware_seen_at: string | null;
  /** Simple with an OTA client (docs/archive/specs/ota.md §3.2). */
  ota_capable: boolean;
  /** Set while an update is offered; the offer is always the product's current release. */
  ota_offered_at: string | null;
  ota_error: string | null;
  ota_error_at: string | null;
  /** The release `ota_error` was for (TIN-1791); null when not known. */
  ota_error_version: string | null;
  /** The console can restart it (contract #125): its firmware takes `restart` and it reported a `boot`. */
  restart_capable: boolean;
  /** Set while a restart waits for the switch's next check-in. */
  restart_requested_at: string | null;
  /** When the last restart asked for here was done; null again once another is asked for. */
  restarted_at: string | null;
  /** The switch's last Wi-Fi report (docs/device-api.md, "Wi-Fi report"); null when it never sent one. */
  wifi_signal: WifiSignal | null;
  /** Battery level in percent at the last check-in (contract #126); null when it sent none. */
  battery: number | null;
};
