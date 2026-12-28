import { Badge } from "./ui/badge";

/** Marks a thread whose news story has gone on since the thread began. */
export function LaterNewsBadge() {
  return (
    <Badge
      variant="accent"
      title="Posle otvaranja teme stigao je nov tekst ili nova beleška o istoj vesti."
    >
      Dopunjeno
    </Badge>
  );
}
