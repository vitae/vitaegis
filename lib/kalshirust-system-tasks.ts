export const SYSTEM_NODE_IDS = ['bot', 'hermes', 'feeds', 'kalshi', 'supabase', 'vercel', 'github', 'tailscale', 'pc', 'claude', 'gemini'] as const;

export const MAX_TASKS_PER_NODE = 6;
export const MAX_TASK_LENGTH = 180;

export type SystemTasks = Record<string, string[]>;

/** Keeps only known node ids and plain one-line strings; anything else Hermes sends is dropped. */
export function cleanSystemTasks(input: unknown): SystemTasks {
  const out: SystemTasks = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const id of SYSTEM_NODE_IDS) {
    const raw = (input as Record<string, unknown>)[id];
    if (!Array.isArray(raw)) continue;
    const tasks = raw
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.replace(/\s+/g, ' ').trim().slice(0, MAX_TASK_LENGTH))
      .filter((t) => t.length > 0)
      .slice(0, MAX_TASKS_PER_NODE);
    if (tasks.length) out[id] = tasks;
  }
  return out;
}
