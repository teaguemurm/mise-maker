import { AsyncLocalStorage } from 'node:async_hooks';

export interface McpProjectScope {
  pinnedGameDir: string | null;
}

const mcpProjectStorage = new AsyncLocalStorage<McpProjectScope>();

/**
 * Executes an async MCP call scoped to an optional pinned gameDir without mutating
 * the sidecar's global active project context.
 */
export function runWithMcpProjectScope<T>(
  pinnedGameDir: string | null | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const clean =
    typeof pinnedGameDir === 'string' && pinnedGameDir.trim()
      ? pinnedGameDir.trim()
      : null;
  return mcpProjectStorage.run({ pinnedGameDir: clean }, fn);
}

/**
 * Returns the pinned gameDir for the current async MCP request scope, if any.
 */
export function getPinnedMcpGameDir(): string | null {
  return mcpProjectStorage.getStore()?.pinnedGameDir ?? null;
}
