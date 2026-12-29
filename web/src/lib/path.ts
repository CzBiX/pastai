/** Resolves "." and ".." and removes doubled slashes of an absolute path. */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** The absolute path that `path` means in a directory. */
export const joinPath = (dir: string, path: string): string =>
  normalizePath(path.startsWith("/") ? path : `${dir}/${path}`);

/** Whether an absolute path is a directory or below it. */
export const insidePath = (dir: string, path: string): boolean =>
  path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/** The way from a directory to an absolute path. */
export function relativePath(dir: string, path: string): string {
  const from = normalizePath(dir).split("/").filter(Boolean);
  const to = normalizePath(path).split("/").filter(Boolean);
  let same = 0;
  while (same < from.length && same < to.length && from[same] === to[same]) same++;
  return [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/") || ".";
}
