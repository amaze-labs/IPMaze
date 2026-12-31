import type { PathStep } from "@/api/schemas";

/** One step as it is written everywhere: `pp-office 3`, or `inj-meeting` when
 *  there is only one position (#749). */
export const stepText = (s: Pick<PathStep, "name" | "position">) => (s.position == null ? s.name : `${s.name} ${s.position}`);

/** The steps of a cable or of a line, in their order. */
export const pathText = (path: Pick<PathStep, "name" | "position">[]) => path.map(stepText).join(" → ");
