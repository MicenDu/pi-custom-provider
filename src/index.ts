import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { registerCustomProviderCommand } from "./commands.js";
import { ConfigStore } from "./config-store.js";

export default function customProviderExtension(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const store = new ConfigStore(join(agentDir, "models.json"), join(agentDir, "auth.json"));
  registerCustomProviderCommand(pi, store);
}
