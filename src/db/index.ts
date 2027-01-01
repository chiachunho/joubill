import { drizzle } from "drizzle-orm/neon-serverless";

import { serverEnv } from "@/lib/env";

import { createPool } from "./pool";
import * as schema from "./schema";

export const db = drizzle(createPool(serverEnv().DATABASE_URL), { schema });

export { schema };
export * from "./schema";
