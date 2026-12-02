import { unlink } from "node:fs/promises";
import path from "node:path";

/** Deletes `file` only if it is inside `root`. A missing file counts as deleted. */
export async function safeUnlink(file: string, root: string): Promise<boolean> {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    console.warn(`[files] refusing to delete outside the upload directory: ${file}`);
    return false;
  }
  try {
    await unlink(resolved);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return true;
}
