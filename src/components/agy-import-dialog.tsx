"use client";

import {
  open as openDialog,
  save as saveDialog,
} from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingButton } from "@/components/loading-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  type AgyImport,
  type AgySource,
  agyErrorText,
  importAgySessions,
  previewAgyImport,
} from "@/lib/agy";

/** The choice only changes the guide: every file is read the same way. */
const PLATFORMS = [
  { id: "omniroute", name: "OmniRoute" },
  { id: "ninerouter", name: "9router" },
  { id: "sub2api", name: "sub2api" },
  { id: "manager", name: "Antigravity-Manager" },
  { id: "template", name: null },
] as const;

const TEMPLATE = `[
  { "email": "name@gmail.com", "refresh_token": "1//..." },
  { "email": "", "refresh_token": "1//..." }
]
`;

export function AgyImportDialog({
  open,
  onOpenChange,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: (result: AgyImport) => void;
}) {
  const { t } = useTranslation();
  const [platform, setPlatform] =
    useState<(typeof PLATFORMS)[number]["id"]>("ninerouter");
  const [pasted, setPasted] = useState("");
  const [found, setFound] = useState<{
    source: AgySource;
    count: number;
  } | null>(null);
  const [result, setResult] = useState<AgyImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close(next: boolean) {
    if (busy) return;
    if (!next) {
      // Pasted tokens must not wait in memory for the next opening.
      setPasted("");
      setFound(null);
      setResult(null);
      setError(null);
    }
    onOpenChange(next);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(agyErrorText(t, e) ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  const preview = (source: AgySource) =>
    run(async () => {
      setFound(null);
      setFound({ source, count: await previewAgyImport(source) });
    });

  async function chooseFile() {
    const path = await openDialog({
      filters: [{ name: "JSON", extensions: ["json", "txt"] }],
      multiple: false,
    });
    if (typeof path === "string") await preview({ path });
  }

  const saveTemplate = () =>
    run(async () => {
      const path = await saveDialog({
        filters: [{ name: "JSON", extensions: ["json"] }],
        defaultPath: "agy-template.json",
      });
      if (path) await writeTextFile(path, TEMPLATE);
    });

  const confirm = (source: AgySource) =>
    run(async () => {
      const imported = await importAgySessions(source);
      setPasted("");
      setFound(null);
      setResult(imported);
      onImported(imported);
    });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("agy.import.title")}</DialogTitle>
          <DialogDescription>{t("agy.import.description")}</DialogDescription>
        </DialogHeader>
        {result ? (
          <ul className="flex flex-col gap-1 text-sm">
            <li>
              {t("agy.import.done", {
                added: result.added,
                updated: result.updated,
              })}
            </li>
            {result.unknown_owner > 0 && (
              <li>
                {t("agy.import.unknownOwner", { n: result.unknown_owner })}
              </li>
            )}
            {result.not_agy > 0 && (
              <li>{t("agy.import.notAgy", { n: result.not_agy })}</li>
            )}
            {result.unread > 0 && (
              <li>{t("agy.import.unread", { n: result.unread })}</li>
            )}
            {result.needs_email > 0 && (
              <li>{t("agy.import.needsEmail", { n: result.needs_email })}</li>
            )}
            <li className="font-medium">{t("agy.import.deleteFile")}</li>
          </ul>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap gap-2">
              {PLATFORMS.map(({ id, name }) => (
                <Button
                  key={id}
                  size="sm"
                  variant={platform === id ? "default" : "outline"}
                  aria-pressed={platform === id}
                  onClick={() => setPlatform(id)}
                >
                  {name ?? t("agy.import.template")}
                </Button>
              ))}
            </div>
            <p className="whitespace-pre-line text-muted-foreground text-xs leading-relaxed">
              {t(`agy.guide.${platform}`)}
            </p>
            {platform === "template" && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  className="self-start"
                  onClick={() => void saveTemplate()}
                >
                  {t("agy.import.downloadTemplate")}
                </Button>
                <Textarea
                  rows={3}
                  className="max-h-32 resize-none font-mono text-xs"
                  value={pasted}
                  onChange={(e) => {
                    setPasted(e.target.value);
                    setFound(null);
                  }}
                  placeholder={t("agy.import.paste")}
                  aria-label={t("agy.import.paste")}
                  autoComplete="off"
                  spellCheck={false}
                />
              </>
            )}
            <p className="text-xs">{t("agy.import.warning")}</p>
            {found && (
              <p className="font-medium">
                {t("agy.import.found", { n: found.count })}
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive-text text-xs">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => close(false)}>
            {result ? t("common.buttons.close") : t("common.buttons.cancel")}
          </Button>
          {!result && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void chooseFile()}
            >
              {t("agy.import.chooseFile")}
            </Button>
          )}
          {!result && (found || (platform === "template" && pasted.trim())) && (
            <LoadingButton
              isLoading={busy}
              onClick={() =>
                void (found ? confirm(found.source) : preview({ text: pasted }))
              }
            >
              {found ? t("common.buttons.import") : t("agy.import.read")}
            </LoadingButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
