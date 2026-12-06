import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHandler, type RpcMessage } from "../packages/core/mcp-server.ts";
import type { Provider } from "../packages/core/types.ts";
import { PLUGINS_DIR } from "./lib.ts";

export type RpcHandler = (msg: Record<string, unknown>) => Promise<unknown> | unknown;

export interface HubContext {
  suiteRoot?: string | undefined;
}

function discoverProviderDirs(pluginsDir: string): string[] {
  if (!existsSync(pluginsDir)) return [];
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(pluginsDir, d.name, "provider.ts")))
    .map((d) => join(pluginsDir, d.name))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Build in-process JSON-RPC handlers for every provider plugin's `read` tier, keyed by `provider.id`
 * so `litemcp serve --config <suite>` mounts each at `/mcp/<provider>`.
 */
export async function buildHubHandlers(ctx?: HubContext): Promise<Record<string, RpcHandler>> {
  const pluginsDir = ctx?.suiteRoot ? join(ctx.suiteRoot, "plugins") : PLUGINS_DIR;
  const handlers: Record<string, RpcHandler> = {};

  for (const pluginDir of discoverProviderDirs(pluginsDir)) {
    const href = pathToFileURL(join(pluginDir, "provider.ts")).href;
    const mod = (await import(href)) as { default: Provider };
    const provider = mod.default;
    if (Object.hasOwn(handlers, provider.id)) {
      throw new Error(`Duplicate provider id "${provider.id}" in ${pluginDir}`);
    }
    const handle = createHandler(provider, "read");
    handlers[provider.id] = (msg) => handle(msg as RpcMessage);
  }

  return handlers;
}

export default buildHubHandlers;
