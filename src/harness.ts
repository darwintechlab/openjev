/**
 * Small helpers for reading harness state (session transcript) without
 * depending on deep OpenCode schema types. Everything is defensive: the
 * engines must never crash a hook because a message shape surprised us.
 */

export interface SessionReader {
  context(input: { sessionID: string }): Promise<unknown>;
}

type PartLike = string | { type?: string; text?: string };

interface MessageLike {
  type?: string;
  role?: string;
  text?: string;
  info?: {
    type?: string;
    role?: string;
    text?: string;
    parts?: ReadonlyArray<PartLike>;
  };
  parts?: ReadonlyArray<PartLike>;
  content?: string | ReadonlyArray<PartLike>;
}

/** Extract the most recent user-authored text from a session transcript. Pure. */
export function extractLastUserText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  let last: string | undefined;
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const msg = m as MessageLike;

    const role = msg.role ?? msg.info?.role ?? msg.type ?? msg.info?.type;
    if (role !== "user") continue;

    const directText =
      typeof msg.text === "string"
        ? msg.text
        : typeof msg.info?.text === "string"
          ? msg.info.text
          : typeof msg.content === "string"
            ? msg.content
            : "";
    if (directText.trim()) {
      last = directText.trim();
      continue;
    }

    const parts = Array.isArray(msg.parts)
      ? msg.parts
      : Array.isArray(msg.info?.parts)
        ? msg.info.parts
        : Array.isArray(msg.content)
          ? msg.content
          : [];
    const text = parts
      .map((p) =>
        typeof p === "string"
          ? p
          : p && typeof p === "object" && p.type === "text" && typeof p.text === "string"
            ? p.text
            : ""
      )
      .filter((s) => s.length > 0)
      .join("\n")
      .trim();
    if (text) last = text;
  }
  return last;
}

function unwrapMessages(res: unknown): unknown[] {
  if (Array.isArray(res)) return res;
  if (!res || typeof res !== "object") return [];
  const obj = res as { data?: unknown; messages?: unknown };
  if (Array.isArray(obj.messages)) return obj.messages;
  if (Array.isArray(obj.data)) return obj.data;
  if (obj.data && typeof obj.data === "object" && Array.isArray((obj.data as { messages?: unknown }).messages)) {
    return (obj.data as { messages: unknown[] }).messages;
  }
  return [];
}

/** Fetch the transcript and return the last user text. Never throws. */
export async function lastUserText(session: SessionReader, sessionID: string): Promise<string | undefined> {
  let res: unknown;
  try {
    res = await session.context({ sessionID });
  } catch {
    return undefined;
  }
  return extractLastUserText(unwrapMessages(res));
}
