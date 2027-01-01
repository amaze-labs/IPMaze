import type { PathStep, PathStepInput } from "@/api/schemas";

/** A step at a site this access doesn't see (#742). */
export const pathHidden = (path: PathStep[]) => path.some((s) => !s.device_id);

/** A path as it is sent back; one with a hidden step can't be. */
export const pathDraft = (path: PathStep[]): PathStepInput[] =>
  path.flatMap((s) => (s.device_id ? [{ device_id: s.device_id, position: s.position }] : []));
