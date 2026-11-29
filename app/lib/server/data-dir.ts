import path from "node:path";

/**
 * Folder for the SQLite database and the integration token files. DATA_DIR overrides it. On Vercel the project
 * folder is read-only and only /tmp can be written (per instance, wiped on cold starts), so that is the default there.
 */
export const DATA_DIR: string = process.env.DATA_DIR?.trim() || (process.env.VERCEL ? "/tmp/bolpay-data" : path.join(/*turbopackIgnore: true*/ process.cwd(), ".data"));
