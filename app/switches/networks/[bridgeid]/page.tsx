import Link from "next/link";
import { HomeWifi } from "@/app/switches/networks/[bridgeid]/home-wifi";
import { requireSessionUser } from "@/lib/auth";
import { latestFirmware, loadSwitchesView } from "@/lib/bridge-switches";
import { normalizeMac } from "@/lib/tokens";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Wi-Fi networks",
};

// A home's Wi-Fi networks (one home = one Bridge). The data comes from the Bridge's networks API
// in the browser, which also keeps the Bridge's switches polling fast while the page is open.
export default async function BridgeWifiPage({ params, searchParams }: PageProps<"/switches/networks/[bridgeid]">) {
  const user = await requireSessionUser();
  const { bridgeid } = await params;
  // `?switch=<mac>`: the History link of a switch's details opens its row here.
  const { switch: asked } = await searchParams;
  const openMac = typeof asked === "string" ? normalizeMac(asked) : null;
  const [{ bridges }, latest] = await Promise.all([loadSwitchesView(user.id), latestFirmware()]);
  const bridge = bridges.find((item) => item.bridgeid === bridgeid);

  if (!bridge) {
    return (
      <section className="flex flex-col gap-3 rounded-xl border border-dashed border-line bg-cream p-6">
        <h1 className="text-2xl font-semibold tracking-tight">Bridge not found</h1>
        <p className="max-w-xl text-sm text-muted">
          <span className="font-mono text-foreground">{bridgeid}</span> is not a Bridge in this account.
        </p>
        <Link href="/switches" className="text-sm font-medium text-filament hover:underline">
          Back to switches
        </Link>
      </section>
    );
  }

  return <HomeWifi bridgeid={bridge.bridgeid} label={bridge.label} latest={latest} openMac={openMac} />;
}
