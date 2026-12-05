import { resolve } from "node:path";
import { migratePlannerSchema } from "./schema";

const databasePath = resolve(process.env.DATABASE_PATH ?? "../family_dinners_master.sqlite");
const backupDirectory = resolve(process.env.BACKUP_DIRECTORY ?? "../backups");
migratePlannerSchema(databasePath, backupDirectory).then((result) => {
  console.log(result.alreadyMigrated ? "Planner schema already exists." : `Planner schema created. Backup: ${result.backupPath}`);
});
