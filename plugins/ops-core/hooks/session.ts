import { runHook } from "../lib/core/hook-runtime.ts";
import { loadProfile, profileContext } from "../lib/core/profile.ts";

runHook({
  sessionStart: () => ({ additionalContext: profileContext(loadProfile()) }),
});
