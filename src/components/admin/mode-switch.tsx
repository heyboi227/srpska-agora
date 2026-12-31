import { setModeAction } from "@/app/admin/actions";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AgoraConfig } from "@/lib/config/schema";
import { describeSpendingLimits } from "@/lib/queries/costs";

/** Between the demonstration and live mode. The button stands behind what it brings. */
export function ModeSwitch({ config, hasKey }: { config: AgoraConfig; hasKey: boolean }) {
  const isLive = config.runtime.mode === "live";
  return (
    // A new mode closes it again.
    <details key={config.runtime.mode}>
      <summary className={buttonVariants({ variant: "secondary", size: "sm" })}>
        Promeni režim
      </summary>
      <form action={setModeAction} className="mt-2 flex flex-col items-start gap-2">
        <input type="hidden" name="mode" value={isLive ? "mock" : "live"} />
        <p>
          {isLive
            ? "U demonstraciji nema plaćenih poziva, a sve što je napisano ostaje. Sagovornici nastavljaju da pišu, ali po gotovim obrascima. Ako treba da ćute, pauzirajte sve akcije."
            : `Uživo sagovornici pišu pomoću jezičkog modela i svaki poziv se plaća, najviše ${describeSpendingLimits(config.budget)}. Samo uživo nastaju beleške uz vesti i razgovori o njima.`}
        </p>
        {isLive || hasKey ? (
          <Button type="submit" size="sm" variant={isLive ? "secondary" : "danger"}>
            {isLive ? "Vrati demonstraciju" : "Uključi rad uživo"}
          </Button>
        ) : (
          <p>
            Za to je potreban ključ u promenljivoj <code>OPENAI_API_KEY</code>, za sajt i za
            radnika.
          </p>
        )}
      </form>
    </details>
  );
}
