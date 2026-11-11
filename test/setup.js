import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Импортировать до модулей приложения: их пути фиксируются при загрузке.
const sourceRoot = fileURLToPath(new URL("../", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "artik-test-"));
for (const name of ["package.json", "config.yaml", "public", "docs"]) {
  fs.cpSync(path.join(sourceRoot, name), path.join(root, name), { recursive: true });
}
fs.mkdirSync(path.join(root, "test"));
process.chdir(root);
for (const key of [
  "DATA_DIR", "DATABASE_URL", "DATABASE_SSL", "OPENROUTER_API_KEY",
  "TELEGRAM_BOT_TOKEN", "TAVILY_API_KEY", "YOUTUBE_API_KEY",
  "WEB_APP_URL", "WEB_APP_USERNAME", "WEB_APP_PASSWORD", "NODE_ENV",
  "ALLOWED_CHAT_IDS", "REGISTRATION_CODE", "GUIDE_FILE_PATH", "MODEL_FUN",
  "FUN_ADMIN_USER_IDS", "FUN_REQUESTS_PER_MINUTE", "FUN_LLM_REQUESTS_PER_MINUTE",
  "FUN_DAILY_TOKEN_LIMIT", "FUN_MAX_TOKENS", "FUN_LLM_TIMEOUT_MS"
]) delete process.env[key];
process.on("exit", () => {
  process.chdir(sourceRoot);
  if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith("artik-test-")) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
