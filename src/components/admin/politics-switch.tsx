import { setPoliticsAction } from "@/app/admin/actions";
import { Button, buttonVariants } from "@/components/ui/button";

/** Between personas with political convictions and neutral ones. The button stands behind what it brings. */
export function PoliticsSwitch({ takesSides }: { takesSides: boolean }) {
  return (
    // A new setting closes it again.
    <details key={String(takesSides)}>
      <summary className={buttonVariants({ variant: "secondary", size: "sm" })}>
        Promeni odnos prema politici
      </summary>
      <form action={setPoliticsAction} className="mt-2 flex flex-col items-start gap-2">
        <input type="hidden" name="takesSides" value={String(!takesSides)} />
        <p>
          {takesSides
            ? "Bez političkih stavova sagovornici ne staju ni uz jednu stranku ni protiv nje, a o strankama i izborima govori najviše trećina novih tema u zajednici. Ono što je već objavljeno ostaje."
            : "Sa političkim stavovima svaki sagovornik zastupa svoju stranu, za stranke i protiv njih, bez ograničenja broja tema. Ko šta zastupa piše na njegovoj strani. Na glasanje niko ne poziva."}
        </p>
        <Button type="submit" size="sm" variant="secondary">
          {takesSides ? "Isključi političke stavove" : "Uključi političke stavove"}
        </Button>
      </form>
    </details>
  );
}
