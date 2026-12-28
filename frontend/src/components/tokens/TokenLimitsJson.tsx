import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { TokenLimitCatalogue } from "@/api/schemas";
import { TextAreaInput } from "@/components/ui/fields";
import { fromText, spelledOut, toText, type Choice, type TextError } from "@/lib/tokenLimits";

/** Advanced → JSON (#688): the document the API stores. The choice follows
 *  every text that is valid; while it isn't, the window can't be saved. */
export function TokenLimitsJson({
  catalogue,
  choice,
  ceiling,
  onChange,
  onInvalid,
}: {
  catalogue: TokenLimitCatalogue;
  choice: Choice;
  ceiling: Choice;
  onChange: (choice: Choice) => void;
  onInvalid: (invalid: boolean) => void;
}) {
  const { t } = useTranslation("tokenLimits");
  const [text, setText] = useState(() => toText(spelledOut(catalogue, choice)));
  const [error, setError] = useState<TextError | null>(null);
  useEffect(() => () => onInvalid(false), [onInvalid]);

  const edit = (next: string) => {
    setText(next);
    const read = fromText(catalogue, ceiling, next);
    const failed = "error" in read ? read.error : null;
    setError(failed);
    onInvalid(failed !== null);
    if ("limits" in read) onChange(read.limits);
  };

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-default-500">{t("json.help")}</p>
      <p role="status" className={error ? "text-xs text-danger" : "text-xs text-default-500"}>
        {error
          ? "name" in error
            ? t(`json.errors.${error.code}`, { name: error.name })
            : t(`json.errors.${error.code}`)
          : t(choice === null ? "json.everything" : "json.valid")}
      </p>
      <TextAreaInput
        aria-label={t("json.label")}
        value={text}
        onValueChange={edit}
        minRows={18}
        spellCheck={false}
        inputClassName="font-mono text-xs leading-relaxed"
        isInvalid={error !== null}
      />
    </div>
  );
}
