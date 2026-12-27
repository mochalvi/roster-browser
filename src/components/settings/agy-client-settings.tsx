"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingButton } from "@/components/loading-button";
import { SettingBlock } from "@/components/settings/settings-primitives";
import { Input } from "@/components/ui/input";
import {
  type AgyClientStatus,
  agyErrorText,
  getAgyClientStatus,
  setAgyCustomClient,
} from "@/lib/agy";
import { showSuccessToast } from "@/lib/toast-utils";

/**
 * A replacement for the built-in Antigravity client, for when Google changes
 * it. The backend keeps it sealed and never sends it back.
 */
export function AgyClientSettings() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<AgyClientStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getAgyClientStatus()
      .then(setStatus)
      .catch(() => {});
  }, []);

  async function save(id: string, value: string) {
    setBusy(true);
    setError(null);
    try {
      setStatus(await setAgyCustomClient(id, value));
      setClientId("");
      setSecret("");
      showSuccessToast(t("common.buttons.saved"));
    } catch (e) {
      setError(agyErrorText(t, e) ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  const state = status?.custom
    ? t("agy.client.custom")
    : status?.bundled
      ? t("agy.client.bundled")
      : t("agy.errors.clientMissing");

  return (
    <SettingBlock
      label={t("agy.client.title")}
      description={t("agy.client.description")}
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save(clientId, secret);
        }}
      >
        <Input
          variant="soft"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="Client ID"
          aria-label="Client ID"
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
        />
        <div className="flex gap-2">
          <Input
            variant="soft"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Client secret"
            aria-label="Client secret"
            autoComplete="off"
            className="font-mono text-xs"
          />
          <LoadingButton
            type="submit"
            size="sm"
            isLoading={busy}
            disabled={!clientId.trim() || !secret.trim()}
          >
            {t("common.buttons.save")}
          </LoadingButton>
          {status?.custom && (
            <LoadingButton
              type="button"
              variant="soft"
              size="sm"
              isLoading={busy}
              onClick={() => void save("", "")}
            >
              {t("common.buttons.clear")}
            </LoadingButton>
          )}
        </div>
        <p
          role={error ? "alert" : undefined}
          className={
            error
              ? "text-xs text-destructive-text"
              : "text-xs text-muted-foreground"
          }
        >
          {error ?? (status ? state : "")}
        </p>
      </form>
    </SettingBlock>
  );
}
