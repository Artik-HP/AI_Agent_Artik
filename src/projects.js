import {
  initDatabase,
  isDatabaseConfigured,
  dbQuery,
  dbTransaction
} from "./database.js";
import { dataPath } from "./utils/dataDir.js";
import { readJsonStore, updateJsonStore } from "./utils/jsonStore.js";

/**
 * @typedef {Object} ProjectTask
 * @property {string} text
 * @property {boolean} done
 */

/**
 * @typedef {Object} Project
 * @property {string} name
 * @property {string} stack
 * @property {string} status
 * @property {ProjectTask[]} tasks
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {Object<string, Project[]>} ProjectStore
 */

// Файловый fallback (без DATABASE_URL) — на DATA_DIR, см. utils/dataDir.js.
const PROJECTS_FILE = dataPath("projects.json");
const DEFAULT_STATUS = "новый";

/** @type {boolean} */
let databaseReady = false;

/**
 * @param {string | number} chatId
 * @returns {string}
 */
function getKey(chatId = "default") {
  return String(chatId);
}

/**
 * @returns {Promise<boolean>}
 */
async function shouldUseDatabase() {
  if (!isDatabaseConfigured()) {
    return false;
  }

  if (!databaseReady) {
    await initDatabase();
    databaseReady = true;
  }

  return true;
}

/**
 * Сериализует изменения проектов чата между процессами. Проверка наличия,
 * чтение задач и запись должны находиться в одной транзакции.
 * @template T
 * @param {string | number} chatId
 * @param {(client: import("pg").PoolClient) => Promise<T>} run
 * @returns {Promise<T>}
 */
function withProjectTransaction(chatId, run) {
  return dbTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('projects'), hashtext($1));", [getKey(chatId)]);
    return run(client);
  });
}

/**
 * @param {string} name
 * @returns {string}
 */
function normalizeName(name) {
  return String(name || "").trim().toLowerCase();
}

/**
 * @param {unknown} row
 * @returns {Project}
 */
function rowToProject(row) {
  const record = /** @type {Record<string, unknown>} */ (row);
  const rawTasks = record.tasks;

  return {
    name: String(record.name || ""),
    stack: String(record.stack || ""),
    status: String(record.status || DEFAULT_STATUS),
    tasks: Array.isArray(rawTasks) ? /** @type {ProjectTask[]} */ (rawTasks) : [],
    createdAt: String(record.created_at || record.createdAt || ""),
    updatedAt: String(record.updated_at || record.updatedAt || "")
  };
}

/**
 * @param {string | number} chatId
 * @returns {Promise<Project[]>}
 */
export async function listProjects(chatId = "default") {
  if (await shouldUseDatabase()) {
    const result = await dbQuery(
      `
        SELECT name, stack, status, tasks, created_at, updated_at
        FROM projects
        WHERE chat_id = $1
        ORDER BY created_at ASC, id ASC;
      `,
      [getKey(chatId)]
    );

    return result.rows.map(rowToProject);
  }

  const key = getKey(chatId);
  const store = await readJsonStore(PROJECTS_FILE);
  return [...(store[key] || [])];
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @returns {Promise<Project|null>}
 */
export async function getProject(chatId, name) {
  const target = normalizeName(name);

  if (!target) {
    return null;
  }

  const projects = await listProjects(chatId);

  return projects.find(project => normalizeName(project.name) === target) || null;
}

/**
 * Создаёт проект, если его ещё нет. Существующий проект не перезаписывает —
 * иначе повторное «создай проект X» стирало бы уже собранные задачи и стек.
 * @param {string | number} chatId
 * @param {string} name
 * @returns {Promise<{ created: boolean, project: Project }>}
 */
export async function createProject(chatId, name) {
  const trimmedName = String(name || "").trim();
  const now = new Date().toISOString();

  if (await shouldUseDatabase()) {
    return withProjectTransaction(chatId, async client => {
      const existing = await client.query(
        "SELECT * FROM projects WHERE chat_id = $1 AND LOWER(TRIM(name)) = LOWER($2) ORDER BY id LIMIT 1;",
        [getKey(chatId), trimmedName]
      );
      if (existing.rows.length) {
        return { created: false, project: rowToProject(existing.rows[0]) };
      }
      const result = await client.query(
        `
          INSERT INTO projects (chat_id, name, stack, status, tasks, created_at, updated_at)
          VALUES ($1, $2, '', $3, '[]'::jsonb, NOW(), NOW())
          RETURNING name, stack, status, tasks, created_at, updated_at;
        `,
        [getKey(chatId), trimmedName, DEFAULT_STATUS]
      );

      return { created: true, project: rowToProject(result.rows[0]) };
    });
  }

  const key = getKey(chatId);

  return updateJsonStore(PROJECTS_FILE, store => {
    if (!store[key]) {
      store[key] = [];
    }
    const existing = store[key].find(project => normalizeName(project.name) === normalizeName(trimmedName));
    if (existing) {
      return { created: false, project: existing };
    }
    /** @type {Project} */
    const project = {
      name: trimmedName,
      stack: "",
      status: DEFAULT_STATUS,
      tasks: [],
      createdAt: now,
      updatedAt: now
    };

    store[key].push(project);
    return { created: true, project };
  });
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @param {(project: Project) => void} mutate меняет project на месте
 * @returns {Promise<Project|null>}
 */
async function updateProject(chatId, name, mutate) {
  const target = normalizeName(name);

  if (!target) {
    return null;
  }

  if (await shouldUseDatabase()) {
    return withProjectTransaction(chatId, async client => {
      const current = await client.query(
        "SELECT * FROM projects WHERE chat_id = $1 AND LOWER(TRIM(name)) = $2 ORDER BY id LIMIT 1 FOR UPDATE;",
        [getKey(chatId), target]
      );
      if (!current.rows.length) {
        return null;
      }
      const project = rowToProject(current.rows[0]);
      mutate(project);
      const result = await client.query(
        `
          UPDATE projects
          SET stack = $3, status = $4, tasks = $5::jsonb, updated_at = NOW()
          WHERE chat_id = $1 AND id = $2
          RETURNING name, stack, status, tasks, created_at, updated_at;
        `,
        [getKey(chatId), current.rows[0].id, project.stack, project.status, JSON.stringify(project.tasks)]
      );

      return result.rowCount > 0 ? rowToProject(result.rows[0]) : null;
    });
  }

  const key = getKey(chatId);
  return updateJsonStore(PROJECTS_FILE, store => {
    const projects = store[key] || [];
    const project = projects.find(item => normalizeName(item.name) === target);
    if (!project) {
      return null;
    }
    mutate(project);
    project.updatedAt = new Date().toISOString();
    return project;
  });
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @param {string} stack
 * @returns {Promise<Project|null>}
 */
export async function setProjectStack(chatId, name, stack) {
  return updateProject(chatId, name, project => {
    project.stack = String(stack || "").trim();
  });
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @param {string} status
 * @returns {Promise<Project|null>}
 */
export async function setProjectStatus(chatId, name, status) {
  return updateProject(chatId, name, project => {
    project.status = String(status || "").trim() || DEFAULT_STATUS;
  });
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @param {string} taskText
 * @returns {Promise<Project|null>}
 */
export async function addProjectTask(chatId, name, taskText) {
  const text = String(taskText || "").trim();

  if (!text) {
    return null;
  }

  return updateProject(chatId, name, project => {
    project.tasks.push({ text, done: false });
  });
}

/**
 * Отмечает первую совпавшую по тексту незавершённую задачу выполненной.
 * @param {string | number} chatId
 * @param {string} name
 * @param {string} taskText
 * @returns {Promise<{ project: Project|null, found: boolean }>}
 */
export async function completeProjectTask(chatId, name, taskText) {
  const target = normalizeName(taskText);
  let found = false;

  const project = await updateProject(chatId, name, currentProject => {
    const task = currentProject.tasks.find(
      item => !item.done && normalizeName(item.text) === target
    );

    if (task) {
      task.done = true;
      found = true;
    }
  });

  return { project, found };
}

/**
 * @param {string | number} chatId
 * @param {string} name
 * @returns {Promise<boolean>}
 */
export async function deleteProject(chatId, name) {
  const target = normalizeName(name);

  if (!target) {
    return false;
  }

  if (await shouldUseDatabase()) {
    return withProjectTransaction(chatId, async client => {
      const result = await client.query(
        "DELETE FROM projects WHERE chat_id = $1 AND LOWER(TRIM(name)) = $2;",
        [getKey(chatId), target]
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  const key = getKey(chatId);
  return updateJsonStore(PROJECTS_FILE, store => {
    const projects = store[key] || [];
    const index = projects.findIndex(item => normalizeName(item.name) === target);
    if (index === -1) {
      return false;
    }
    projects.splice(index, 1);
    store[key] = projects;
    return true;
  });
}

/**
 * Удаляет все проекты чата. Нужен тестам для изоляции от чужих данных —
 * так же, как memory.clear().
 * @param {string | number} chatId
 * @returns {Promise<boolean>}
 */
export async function clearProjects(chatId = "default") {
  if (await shouldUseDatabase()) {
    return withProjectTransaction(chatId, async client => {
      await client.query("DELETE FROM projects WHERE chat_id = $1;", [getKey(chatId)]);
      return true;
    });
  }

  const key = getKey(chatId);

  return updateJsonStore(PROJECTS_FILE, store => {
    store[key] = [];
    return true;
  });
}
