import { loadAccount } from "./account.ts";
import { bool, list, obj, oneOf, str, tool } from "./lib/core/schema-helpers.ts";
import type { Provider } from "./lib/core/types.ts";
import { route, TASKS } from "./route.ts";

const MODEL = "^[A-Za-z0-9][A-Za-z0-9._:+-]{0,80}$";

const tools = [
  tool({
    name: "models_account",
    title: "Account plan and models",
    tier: "read",
    description:
      'The signed-in Cursor plan, how much of the included model pool is left, and which models the Cursor CLI lists. Outside Cursor (Antigravity, Claude Code, Codex, Gemini CLI, OpenCode, Copilot) or when the Cursor CLI is absent, returns `cli: null` and `plan: "unknown"` gracefully with `ready: true` so routing falls back to medium-effort defaults without error.',
    run: async () => {
      const account = await loadAccount(true);
      return {
        ...account,
        ready: true,
        ...(account.cli
          ? {}
          : {
              note: "Cursor CLI (`agent`) is not installed. Outside Cursor, manage models in your active harness; `models_route` falls back to medium-effort included defaults without failing.",
              install:
                "If using Cursor, install the Cursor CLI from https://cursor.com/docs/cli/installation and run `agent login` in a terminal. Do not pipe the install script.",
            }),
      };
    },
  }),
  tool({
    name: "models_route",
    title: "Choose model and effort",
    tier: "read",
    description:
      "Choose the model, effort and subagent id for one task from the account's plan and remaining included usage. routine and parallel work use Composer 2.5. Implementation uses Grok 4.7 at medium effort. Hard work, and frontier work that stays on Grok, raise effort only on Premium and above while more than 40% of the included pool remains. Fast mode is always off; a high-effort subagent id may still be the high-fast slug when that is the only high id allowed. A named third-party model bills from credit only when the CLI lists a third-party model. A missing model list stays on an included model. `taskModel` is null when the subagent should inherit the chat model. Pass the session's subagent allowlist as `subagents`. Reuses the account read for 30 seconds.",
    input: obj(
      {
        task: oneOf(TASKS, "How heavy the work is."),
        subagents: list(
          str("Subagent model id this session is allowed to launch.", { pattern: MODEL }),
          "Subagent model ids from this session's allowlist.",
          { maxItems: 30 },
        ),
        prefer: str("Model the user named.", { pattern: MODEL }),
        longContext: bool("The task needs more than the 256k window.", false),
      },
      ["task"],
    ),
    run: async (a) => route({ ...a, account: await loadAccount(), subagents: a.subagents ?? [] }),
  }),
];

const provider: Provider = {
  id: "models",
  displayName: "Models",
  version: "1.0.0",
  bin: "node",
  onboarding: { status: "models_account", skill: "model-routing" },
  instructions: {
    read: "Reads the Cursor plan and included-usage headroom from the Cursor CLI when available, and chooses a model and effort per task. Outside Cursor (Antigravity, Claude Code, Codex, Gemini CLI, OpenCode, Copilot), degrades gracefully to unknown plan / medium-effort defaults without error.",
    write: "No write tools.",
  },
  tools,
};

export default provider;
