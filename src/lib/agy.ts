import { invoke } from "@tauri-apps/api/core";
import type { TFunction } from "i18next";
import type { GoogleAccount } from "./accounts";

/** Mirrors `agy::AgyState`: what the last test of a session said. */
export type AgyState =
  | "Unknown"
  | "Ok"
  | "Verify"
  | "Banned"
  | "Limited"
  | "Login";

/** An imported Antigravity (agy) session. Its token stays in the backend. */
export interface AgySession {
  email: string;
  state: AgyState;
  checked_at: number | null;
}

export interface AgyImport {
  added: number;
  updated: number;
  unknown_owner: number;
  not_agy: number;
  unread: number;
  needs_email: number;
  sessions: AgySession[];
}

export interface AgyClientStatus {
  bundled: boolean;
  custom: boolean;
}

/** A chosen file, or pasted tokens. */
export type AgySource = { path: string } | { text: string };

export const listAgySessions = () => invoke<AgySession[]>("list_agy_sessions");

export const previewAgyImport = (source: AgySource) =>
  invoke<number>("preview_agy_import", { ...source });

export const importAgySessions = (source: AgySource) =>
  invoke<AgyImport>("import_agy_sessions", { ...source });

export const checkAgySession = (accountId: string) =>
  invoke<AgyState>("check_agy_session", { accountId });

/** Opens Google's verification as that account; its owner does the steps. */
export const openAgyVerification = (accountId: string) =>
  invoke<AgyState>("open_agy_verification", { accountId });

export const getAgyClientStatus = () =>
  invoke<AgyClientStatus>("get_agy_client_status");

/** Two empty strings forget the custom client. */
export const setAgyCustomClient = (clientId: string, clientSecret: string) =>
  invoke<AgyClientStatus>("set_agy_custom_client", { clientId, clientSecret });

export const removeGoogleAccount = (accountId: string) =>
  invoke<GoogleAccount[]>("remove_google_account", { accountId });

const ERROR_KEYS: Record<string, string> = {
  AGY_NO_SESSIONS: "agy.errors.noSessions",
  AGY_FILE_IS_DATABASE: "agy.errors.database",
  AGY_FILE_UNREADABLE: "agy.errors.unreadable",
  AGY_CLIENT_MISSING: "agy.errors.clientMissing",
  AGY_CLIENT_REJECTED: "agy.errors.clientRejected",
  AGY_CLIENT_INVALID: "agy.errors.clientInvalid",
  AGY_NETWORK: "agy.errors.network",
  AGY_WRONG_OWNER: "agy.errors.wrongOwner",
  AGY_NOT_AGY: "agy.errors.notAgy",
  AGY_ACCOUNT_BANNED: "agy.errors.banned",
  AGY_NO_SESSION: "agy.errors.noSession",
  AGY_NO_LINK: "agy.errors.noLink",
  COOKIES_BUSY: "agy.errors.browserBusy",
  ACCOUNT_STILL_SIGNED_IN: "agy.errors.stillSignedIn",
};

/** An agy error in words, or null when the code belongs to something else. */
export function agyErrorText(t: TFunction, error: unknown): string | null {
  const code = String(error);
  if (ERROR_KEYS[code]) return t(ERROR_KEYS[code]);
  const status = code.match(/^AGY_CHECK_FAILED_HTTP_(\d+)$/)?.[1];
  return status ? t("agy.errors.failed", { status }) : null;
}
