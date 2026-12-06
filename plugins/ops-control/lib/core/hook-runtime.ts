// GENERATED from packages/core/hook-runtime.ts by scripts/sync-core.ts. Edit the source, then run `pnpm run sync`.
import type { CanonicalHookEvent, CanonicalHookInput, CanonicalHookResult } from "./types.ts";

export type HookHandler = (
  payload: CanonicalHookInput,
) => CanonicalHookResult | Promise<CanonicalHookResult>;

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

/**
 * Dispatch a canonical hook invocation. The event name comes from argv[2] (preferred)
 * or the payload's `event` field. Handlers listed in `failClosed` deny with exit code 2
 * on internal errors; others fail open with an empty response.
 */
export async function runHook(
  handlers: Partial<Record<CanonicalHookEvent, HookHandler>>,
  { failClosed = [] }: { failClosed?: CanonicalHookEvent[] } = {},
): Promise<void> {
  const argvEvent = process.argv[2] as CanonicalHookEvent | undefined;
  let event: CanonicalHookEvent | undefined = argvEvent;
  try {
    const raw = await readStdin();
    const parsed = (raw.trim() ? JSON.parse(raw) : {}) as Partial<CanonicalHookInput>;
    event ??= parsed.event;
    const payload: CanonicalHookInput = {
      harness: parsed.harness ?? "canonical",
      event: event ?? "preToolUse",
      ...parsed,
    };
    const handler = event ? handlers[event] : undefined;
    const response = handler ? await handler(payload) : {};
    process.stdout.write(JSON.stringify(response));
  } catch (err) {
    const error = err as Error;
    process.stderr.write(`[ops-hook:${event ?? "unknown"}] ${error.stack ?? error.message}\n`);
    if (event && failClosed.includes(event)) {
      const denied: CanonicalHookResult = {
        decision: "deny",
        continue: false,
        reason: "Hook failed closed due to an internal error.",
      };
      process.stdout.write(JSON.stringify(denied));
      process.exitCode = 2;
      return;
    }
    process.stdout.write("{}");
  }
}
