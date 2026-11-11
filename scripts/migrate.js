import "dotenv/config";
import { dbTransaction, closeDatabase, isDatabaseConfigured } from "../src/database.js";
import { migrate } from "../src/fun/migrations.js";

try {
  if (!isDatabaseConfigured()) throw new Error("Для миграций требуется DATABASE_URL.");
  console.log("Применены миграции:", await migrate(dbTransaction));
} catch (error) {
  console.error("Миграции не применены:", error.message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
