import { Spinner } from "@heroui/react";

/** Held in place of the app until it is known what to open. */
export function FullPageSpinner() {
  return (
    <div className="min-h-dvh flex items-center justify-center bg-background">
      <Spinner color="accent" size="lg" />
    </div>
  );
}
