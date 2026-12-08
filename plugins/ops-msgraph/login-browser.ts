#!/usr/bin/env node
/**
 * CLI entry point for `node plugins/ops-msgraph/login-browser.ts`.
 * Delegates to pure-Node OAuth2 PKCE / device-code login in `login.ts`.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runLogin } from "./login.ts";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  runLogin(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: Error) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
