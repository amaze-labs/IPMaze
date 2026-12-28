/**
 * Every failed mutation says so in ONE place (#287): a danger toast,
 * bottom-right, above any open modal. A `useMutation` needs no code of its
 * own to be seen — a page delete used to fail in silence, a modal's error
 * line used to sit below the fold.
 *
 * `meta.conflict` is the sentence a 409 on a unique name reads as (handed
 * to `formatApiError`); `meta.errorToast: false` opts out, ONLY for an error
 * already drawn next to the control that caused it (a wrong old password, the
 * next-IP lookup whose 409 is the "network full" hint), or a function of the
 * error when only some of them are drawn there. `ModalError` is for
 * client-side errors, never an API one.
 */
import { MutationCache } from "@tanstack/react-query";
import { toast } from "@heroui/react";

import { ApiError, formatApiError } from "@/api/client";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** `false`: the caller draws this error next to its own control. A
       *  function says it for one error. */
      errorToast?: false | ((err: unknown) => boolean);
      /** What a 409 on a unique name reads as. */
      conflict?: string;
    };
  }
}

/** HeroUI's 4 s is short for a 422 listing several fields; hover pauses it. */
export const ERROR_TOAST_MS = 8000;

export const mutationCache = new MutationCache({
  onError: (err, _vars, _ctx, mutation) => {
    const wanted = mutation.meta?.errorToast;
    if (wanted === false || (typeof wanted === "function" && !wanted(err))) return;
    // A 401 already logs the user out (`ipmaze:unauthorized`): the login
    // page is the message. So is the page of a suspended account (#681).
    if (err instanceof ApiError && (err.status === 401 || err.code === "account_suspended")) return;
    toast.danger(formatApiError(err, { conflict: mutation.meta?.conflict }), { timeout: ERROR_TOAST_MS });
  },
});
