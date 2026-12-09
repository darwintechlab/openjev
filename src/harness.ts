/**
 * Small helpers for reading harness state (session transcript) without
 * depending on deep OpenCode schema types. Everything is defensive: the
 * engines must never crash a hook because a message shape surprised us.
 */

export interface SessionReader {
  context(input: { sessionID: string }): Promise<unknown>;
}

/** Extract the most recent user-authored text from a session transcript. Pure. */
export function extractLastUserText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  let last: string | undefined;
  for (const m of messages) {
    const msg = m as {
      role?: string;
      info?: { role?: string };
      parts?: ReadonlyArray<{ type?: string; text?: string }>;
    };
    const role = msg.role ?? msg.info?.role;
    if (role !== "user") continue;
    const parts = msg.parts ?? (msg.info as { parts?: ReadonlyArray<{ type?: string; text?: string }> } | undefined)?.parts ?? [];
    const text = parts
      .filter((p) => p?.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim();
    if (text) last = text;
  }
  return last;
}

/** Fetch the transcript and return the last user text. Never throws. */
export async function lastUserText(session: SessionReader, sessionID: string): Promise<string | undefined> {
  const res = await session.context({ sessionID });
  const messages = Array.isArray(res) ? res : ((res as { data?: unknown })?.data ?? []);
  return extractLastUserText(messages);
}
