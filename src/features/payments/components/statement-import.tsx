"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { UploadIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { importStatement, startUpload } from "../actions";
import {
  parseMaybankCsv,
  type StatementRefusal,
} from "../lib/statement/maybank";
import { MAX_STATEMENT_BYTES } from "../schemas";

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const REFUSAL_KEYS = {
  not_maybank: "notMaybank",
  no_money_in: "noMoneyIn",
  too_many_lines: "tooManyLines",
} as const satisfies Record<StatementRefusal, string>;

/**
 * Imports a Maybank CSV statement (spec 0008, AC-49), owner only. The file
 * is read here first, so a file that is not a Maybank export is refused at
 * once; then the original goes to the private statements bucket through
 * the two step upload, and the parsed money in lines are imported. The
 * request id belongs to the chosen file, so Retry never imports it twice.
 */
export function StatementImport() {
  const t = useTranslations("payments.statement");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = { file: useId(), hint: useId(), error: useId() };
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | undefined>(undefined);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const pick = (next: File | undefined) => {
    setFile(next);
    setRequestId(crypto.randomUUID());
    setProblem(undefined);
  };

  const run = async () => {
    if (file === undefined) {
      setProblem(t("pickFile"));
      return;
    }
    if (file.size > MAX_STATEMENT_BYTES) {
      setProblem(t("tooBig"));
      return;
    }
    setProblem(undefined);
    setBusy(true);
    const bytes = await file.arrayBuffer();
    const parsed = parseMaybankCsv(new TextDecoder().decode(bytes));
    if (!parsed.ok) {
      setBusy(false);
      setProblem(t(REFUSAL_KEYS[parsed.error]));
      return;
    }

    const started = await startUpload({
      purpose: "statement",
      fingerprint: hex(await crypto.subtle.digest("SHA-256", bytes)),
      ext: "csv",
    });
    if (!started.ok) {
      setBusy(false);
      setProblem(tAll(started.messageKey));
      return;
    }
    const { error } = await createSupabaseBrowserClient()
      .storage.from(started.data.bucket)
      .uploadToSignedUrl(
        started.data.path,
        started.data.token,
        new Blob([bytes], { type: "text/csv" }),
        { contentType: "text/csv" },
      );
    if (error) {
      setBusy(false);
      setProblem(t("uploadFailed"));
      return;
    }

    const result = await importStatement({
      requestId,
      pendingUploadId: started.data.pendingUploadId,
      lines: [...parsed.lines],
    });
    setBusy(false);
    if (!result.ok) {
      setProblem(tAll(result.messageKey));
      return;
    }
    toast.success(
      t("imported", {
        new: result.data.newCount,
        skipped: result.data.skippedCount,
        matched: result.data.matchedCount,
      }),
    );
    if (inputRef.current !== null) {
      inputRef.current.value = "";
    }
    pick(undefined);
    router.refresh();
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <label htmlFor={ids.file} className="type-label">
        {t("fileLabel")}
      </label>
      <p id={ids.hint} className="max-w-prose text-text-muted type-small">
        {t("fileHint")}
      </p>
      <input
        ref={inputRef}
        id={ids.file}
        type="file"
        accept=".csv,text/csv"
        disabled={busy}
        aria-describedby={
          problem === undefined ? ids.hint : `${ids.hint} ${ids.error}`
        }
        aria-invalid={problem !== undefined}
        onChange={(event) => pick(event.target.files?.[0])}
        className="min-h-11 max-w-full text-text file:mr-4 file:min-h-11 file:rounded-md file:border file:border-edge file:bg-surface-2 file:px-4 file:text-text"
      />
      {problem === undefined ? undefined : (
        <p id={ids.error} role="alert" className="text-danger type-small">
          {problem}
        </p>
      )}
      <Button
        type="submit"
        className="self-start"
        loading={busy}
        aria-busy={busy}
      >
        <UploadIcon aria-hidden="true" />
        {busy ? t("importing") : t("import")}
      </Button>
    </form>
  );
}
