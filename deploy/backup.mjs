import { DatabaseSync, backup } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dbPath = process.env.DB_PATH;
const outDir = process.env.BACKUP_DIR;
const keep = Number.parseInt(process.env.BACKUP_KEEP ?? "14", 10);

if (!dbPath || !outDir) {
  console.error("需要环境变量 DB_PATH 与 BACKUP_DIR");
  process.exit(1);
}
if (!fs.existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(outDir, `tracker-${stamp}.db`);

const db = new DatabaseSync(dbPath, { readOnly: true });
await backup(db, target);
db.close();

const files = fs
  .readdirSync(outDir)
  .filter((f) => /^tracker-.*\.db$/.test(f))
  .sort();
for (const stale of files.slice(0, Math.max(0, files.length - keep))) {
  fs.rmSync(path.join(outDir, stale));
}

console.log(`备份完成：${target}`);
