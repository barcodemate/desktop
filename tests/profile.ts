import { writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * A fresh profile meets the usage notice, which sits in front of the app until
 * it is agreed to. Tests that are not about that notice start from a profile
 * that has already agreed. Test builds send nothing either way.
 */
export const settled = (userData: string) =>
  writeFile(path.join(userData, "usage.json"), JSON.stringify({ enabled: true, notice: 2, install: "00000000-0000-4000-8000-000000000000", log: [] }));
