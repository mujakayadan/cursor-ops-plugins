import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { opsHome } from "./lib/core/config.ts";
import { isWithinRoot } from "./lib/core/paths.ts";
import { ToolError } from "./lib/core/schema-helpers.ts";

const DEFAULT_API = "https://api.inhouse.ai";
const TIMEOUT_MS = 60_000;
const REPLY_TIMEOUT_MS = 45_000;
const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
const REPLY_MAX_CHARS = 16_000;
const STORAGE_ID_MAX = 20;

export interface InhouseStatus {
  ready: boolean;
  host: string | null;
}

interface Endpoint {
  base: string;
  token: string;
  host: string;
}

function endpoint(env: NodeJS.ProcessEnv = process.env): Endpoint | null {
  const token = env.INHOUSE_ACCESS_TOKEN?.trim() ?? "";
  if (!token) return null;
  const raw = env.INHOUSE_API_URL?.trim() || DEFAULT_API;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ToolError("INHOUSE_API_URL must be an absolute URL");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ToolError("INHOUSE_API_URL must be https, or http on localhost");
  }
  return { base: url.origin.replace(/\/$/, ""), token, host: url.host };
}

export function inhouseStatus(env: NodeJS.ProcessEnv = process.env): InhouseStatus {
  try {
    const ep = endpoint(env);
    return { ready: Boolean(ep), host: ep?.host ?? null };
  } catch {
    return { ready: false, host: null };
  }
}

async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const ep = endpoint(env);
  if (!ep) {
    throw new ToolError(
      "Set INHOUSE_ACCESS_TOKEN to a Bearer access token from a signed-in Inhouse session. Do not paste the token into chat.",
    );
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${ep.token}`,
    Accept: "application/json",
  };
  const init: RequestInit = {
    method,
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${ep.base}${path}`, init).catch((err: Error) => {
    throw new ToolError(`${ep.host} unreachable: ${err.message}`);
  });
  const text = await res.text();
  let data: unknown = text;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text.slice(0, 500);
    }
  }
  if (!res.ok) {
    const detail =
      typeof data === "object" && data && "message" in data
        ? String((data as { message: unknown }).message)
        : typeof data === "string"
          ? data
          : text.slice(0, 200);
    throw new ToolError(
      `${ep.host} ${method} ${path} returned ${res.status}${detail ? `: ${detail}` : ""}`,
    );
  }
  return data as T;
}

export interface InhouseProfile {
  userId: string | null;
  firstName: string | null;
  lastName: string | null;
  subscriptionStatus: string | null;
  subscriptionType: string | null;
  threadsRemainingAsk: number | null;
  threadsRemainingDraft: number | null;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function optionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Account summary from GET /api/user/get-metadata. */
export async function getMetadata(env?: NodeJS.ProcessEnv): Promise<InhouseProfile> {
  const raw = await api<Record<string, unknown>>("GET", "/api/user/get-metadata", undefined, env);
  return {
    userId: optionalString(raw.user_id),
    firstName: optionalString(raw.first_name),
    lastName: optionalString(raw.last_name),
    subscriptionStatus: optionalString(raw.subscription_status),
    subscriptionType: optionalString(raw.subscription_type),
    threadsRemainingAsk: optionalNumber(raw.threads_remaining_ask),
    threadsRemainingDraft: optionalNumber(raw.threads_remaining_draft),
  };
}

export function listThreads(env?: NodeJS.ProcessEnv) {
  return api<unknown>("GET", "/api/user/list-threads", undefined, env);
}

export function documentLibrary(env?: NodeJS.ProcessEnv) {
  return api<unknown>("GET", "/api/user/document-library", undefined, env);
}

export function listMessages(threadId: string, source = "ops", env?: NodeJS.ProcessEnv) {
  const q = encodeURIComponent(source);
  return api<unknown>(
    "GET",
    `/api/thread/${encodeURIComponent(threadId)}/list-messages?source=${q}`,
    undefined,
    env,
  );
}

interface PresignResponse {
  url?: string;
  upload_url?: string;
  presigned_url?: string;
  storage_id?: string;
  id?: string;
  attachment_id?: string;
  /** S3 browser POST policy fields when present; upload with multipart POST, not PUT. */
  upload_fields?: Record<string, string>;
  [key: string]: unknown;
}

function pickUploadUrl(data: PresignResponse): string {
  const url =
    (typeof data.url === "string" && data.url) ||
    (typeof data.upload_url === "string" && data.upload_url) ||
    (typeof data.presigned_url === "string" && data.presigned_url) ||
    (typeof data.presignedUrl === "string" && data.presignedUrl);
  if (!url) throw new ToolError("presign response missing upload URL");
  return url;
}

function pickStorageId(data: PresignResponse): string {
  const id =
    (typeof data.storage_id === "string" && data.storage_id) ||
    (typeof data.id === "string" && data.id) ||
    (typeof data.attachment_id === "string" && data.attachment_id);
  if (!id) throw new ToolError("presign response missing storage id");
  return id;
}

async function uploadPresignedBytes(
  uploadUrl: string,
  bytes: Uint8Array,
  fileName: string,
  fields: Record<string, string> | undefined,
): Promise<void> {
  const entries = fields && typeof fields === "object" ? Object.entries(fields) : [];
  if (entries.length > 0) {
    const form = new FormData();
    for (const [key, value] of entries) {
      form.append(key, String(value));
    }
    // S3 POST policies require the file field after policy form fields.
    form.append("file", new Blob([new Uint8Array(bytes)]), fileName);
    const res = await fetch(uploadUrl, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err: Error) => {
      throw new ToolError(`upload POST failed: ${err.message}`);
    });
    if (!res.ok) throw new ToolError(`upload returned ${res.status}`);
    return;
  }

  const res = await fetch(uploadUrl, {
    method: "PUT",
    body: new Uint8Array(bytes),
    headers: { "Content-Type": "application/octet-stream" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err: Error) => {
    throw new ToolError(`upload PUT failed: ${err.message}`);
  });
  if (!res.ok) throw new ToolError(`upload returned ${res.status}`);
}

/** Presign, upload bytes (S3 POST policy or PUT), complete. Returns storage id and file name. */
export async function uploadFile(
  absolutePath: string,
  name: string | undefined,
  env?: NodeJS.ProcessEnv,
): Promise<{ storageId: string; name: string; bytes: number }> {
  const real = realpathSync(absolutePath);
  if (isWithinRoot(real, opsHome())) {
    throw new ToolError("path must not be under the ops home directory");
  }
  const st = statSync(real);
  if (!st.isFile()) throw new ToolError("path is not a file");
  if (st.size > UPLOAD_MAX_BYTES) {
    throw new ToolError(`file larger than ${UPLOAD_MAX_BYTES} bytes`);
  }
  const fileName = (name?.trim() || basename(real)).trim();
  if (!fileName || /[/\\]/.test(fileName) || fileName.includes("..")) {
    throw new ToolError("file name must be a plain filename without path separators");
  }
  const raw = await api<PresignResponse | { data: PresignResponse }>(
    "POST",
    "/api/get-presigned-upload-url",
    { file_name: fileName },
    env,
  );
  const data = (
    "data" in raw && raw.data && typeof raw.data === "object" ? raw.data : raw
  ) as PresignResponse;
  const uploadUrl = pickUploadUrl(data);
  const storageId = pickStorageId(data);
  await uploadPresignedBytes(uploadUrl, readFileSync(real), fileName, data.upload_fields);
  await api("POST", `/api/attachments/${encodeURIComponent(storageId)}/complete`, null, env);
  return { storageId, name: fileName, bytes: st.size };
}

/** Map https API origin to the SPA websocket base (wss://host). */
export function websocketBase(apiBase: string): string {
  const url = new URL(apiBase);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.origin;
}

/** Random id matching the SPA's createMessage trigger_ws_message_id. */
export function triggerId(): string {
  return (Math.random() + 1).toString(36).substring(2, 8);
}

export interface AddMessageFrame {
  action: "chat/add-message";
  payload: {
    thread_id: string;
    message: string;
    reference_doc_storage_ids?: string[];
  };
  trigger_ws_message_id: string;
}

/** Build the undocumented SPA websocket frame for posting into an existing thread. */
export function buildAddMessageFrame(
  threadId: string,
  message: string,
  storageIds?: string[],
  id: string = triggerId(),
): AddMessageFrame {
  const payload: AddMessageFrame["payload"] = {
    thread_id: threadId,
    message,
  };
  if (storageIds?.length) payload.reference_doc_storage_ids = storageIds;
  return {
    action: "chat/add-message",
    payload,
    trigger_ws_message_id: id,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function frameError(data: Record<string, unknown>): string | null {
  const payload = data.payload;
  if (!isRecord(payload)) return null;
  if (typeof payload.error === "string" && payload.error.trim()) return payload.error.trim();
  if (typeof payload.message === "string" && /error|fail|denied|limit/i.test(payload.message)) {
    return payload.message.trim();
  }
  return null;
}

export interface ThreadReplyResult {
  threadId: string;
  triggerId: string;
  acknowledged: boolean;
  ackAction: string | null;
}

async function messageAppearsInThread(
  threadId: string,
  needle: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    const raw = await listMessages(threadId, "ops", env);
    return JSON.stringify(raw).includes(needle);
  } catch {
    return false;
  }
}

/**
 * Post a user message into an existing Inhouse thread over the SPA websocket
 * (`wss://…/ws?token=`), matching chat/add-message. Optional storage ids from
 * inhouse_upload become reference_doc_storage_ids on the same frame.
 * Prefers a websocket chat/message-added ack; falls back to list-messages.
 */
export async function replyToThread(
  threadId: string,
  message: string,
  storageIds?: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<ThreadReplyResult> {
  const text = message.trim();
  if (!text) throw new ToolError("message is empty");
  if (text.length > REPLY_MAX_CHARS) {
    throw new ToolError(`message longer than ${REPLY_MAX_CHARS} characters`);
  }
  const ids = (storageIds ?? [])
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, STORAGE_ID_MAX);
  if ((storageIds?.length ?? 0) > STORAGE_ID_MAX) {
    throw new ToolError(`at most ${STORAGE_ID_MAX} reference_doc_storage_ids`);
  }

  const ep = endpoint(env);
  if (!ep) {
    throw new ToolError(
      "Set INHOUSE_ACCESS_TOKEN to a Bearer access token from a signed-in Inhouse session. Do not paste the token into chat.",
    );
  }
  if (typeof WebSocket === "undefined") {
    throw new ToolError("WebSocket is not available in this Node runtime");
  }

  const frame = buildAddMessageFrame(threadId, text, ids.length ? ids : undefined);
  const url = `${websocketBase(ep.base)}/ws?token=${encodeURIComponent(ep.token)}`;
  const needle = text.length > 80 ? text.slice(0, 80) : text;

  const wsResult = await new Promise<ThreadReplyResult>((resolve, reject) => {
    let settled = false;
    let opened = false;
    let sent = false;
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      if (sent) {
        finish({
          threadId,
          triggerId: frame.trigger_ws_message_id,
          acknowledged: false,
          ackAction: null,
        });
        return;
      }
      fail(new ToolError(`websocket reply timed out after ${REPLY_TIMEOUT_MS}ms`));
    }, REPLY_TIMEOUT_MS);

    const finish = (result: ThreadReplyResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      reject(err);
    };

    ws.addEventListener("open", () => {
      opened = true;
      try {
        ws.send(JSON.stringify(frame));
        sent = true;
      } catch (err) {
        fail(new ToolError(`websocket send failed: ${(err as Error).message}`));
      }
    });

    ws.addEventListener("message", (event) => {
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!isRecord(data)) return;
      const action = typeof data.action === "string" ? data.action : "";
      const trigger =
        typeof data.trigger_ws_message_id === "string" ? data.trigger_ws_message_id : "";
      const err = frameError(data);
      if (err && (trigger === frame.trigger_ws_message_id || action === "chat/add-message")) {
        fail(new ToolError(`Inhouse rejected the reply: ${err}`));
        return;
      }
      const acked =
        trigger === frame.trigger_ws_message_id &&
        (action === "chat/message-added" ||
          action === "message_added" ||
          action === "new_message" ||
          action.endsWith("/message-added"));
      if (acked) {
        finish({
          threadId,
          triggerId: frame.trigger_ws_message_id,
          acknowledged: true,
          ackAction: action,
        });
      }
    });

    ws.addEventListener("error", () => {
      fail(
        new ToolError(
          opened ? "websocket error after open" : `websocket connect failed (${url.split("?")[0]})`,
        ),
      );
    });

    ws.addEventListener("close", () => {
      if (settled) return;
      if (sent) {
        finish({
          threadId,
          triggerId: frame.trigger_ws_message_id,
          acknowledged: false,
          ackAction: null,
        });
        return;
      }
      fail(new ToolError("websocket closed before open"));
    });
  });

  if (wsResult.acknowledged) return wsResult;

  for (let i = 0; i < 8; i++) {
    if (await messageAppearsInThread(threadId, needle, env)) {
      return {
        ...wsResult,
        acknowledged: true,
        ackAction: wsResult.ackAction ?? "list-messages",
      };
    }
    await new Promise((r) => setTimeout(r, 750));
  }

  throw new ToolError(
    "reply was sent on the websocket but Inhouse did not acknowledge it (no chat/message-added and message not visible in list-messages yet)",
  );
}
