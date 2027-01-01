/** What an answer keeps back (#742): the field is empty in it and named here. */
export type Withheld = { _withheld?: string[] };

/** The record has something there, at a site this access doesn't see: never
 *  "free", "none" or "not connected". */
export const hides = (row: Withheld, ...fields: string[]) => fields.some((f) => row._withheld?.includes(f));
