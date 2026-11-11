import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

/** Автоматически подключает только плагины, поставленные в исходниках приложения. */
export async function loadPlugins(root = new URL("./plugins/", import.meta.url)) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const plugins = [];
  const commands = new Set(["fun", "work", "start"]);
  const tools = new Set();
  for (const entry of entries.filter(item => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = root instanceof URL ? new URL(`${entry.name}/index.js`, root) : pathToFileURL(path.join(root, entry.name, "index.js"));
    const plugin = (await import(file.href)).default;
    if (!plugin || plugin.id !== entry.name || !/^[a-z][a-z0-9_-]*$/.test(plugin.id) || !plugin.title || typeof plugin.enabledByDefault !== "boolean") throw new Error(`Некорректный фан-плагин: ${entry.name}`);
    for (const field of ["commands", "callbacks", "tools", "migrations"]) if (!Array.isArray(plugin[field])) throw new Error(`Нет ${field} у ${plugin.id}`);
    for (const command of plugin.commands) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(command.name) || typeof command.run !== "function" || commands.has(command.name)) throw new Error(`Некорректная или повторная команда: ${command.name}`);
      commands.add(command.name);
    }
    for (const tool of plugin.tools) {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(tool.name) || tools.has(tool.name) || !tool.schema?.safeParse || typeof tool.run !== "function") throw new Error(`Некорректный инструмент: ${tool.name}`);
      tools.add(tool.name);
    }
    if (plugin.callbacks.some(name => !plugin.commands.some(command => command.name === name))) throw new Error(`Callback без команды у ${plugin.id}`);
    plugins.push({ ...plugin, directory: new URL("./", file) });
  }
  return plugins;
}
