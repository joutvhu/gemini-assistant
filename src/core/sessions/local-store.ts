import fs from "node:fs";
import path from "node:path";
import { getSessionsStorePath } from "../config/paths.js";
import { withFileLock } from "../transport/lock.js";

export interface LocalSessionRecord {
  conversationId: string;
  alias?: string;
  title?: string;
  lastModeId?: string;
  lastResponseId?: string;
  lastChoiceId?: string;
  turnCount: number;
  createdAt: string;
  updatedAt: string;
}

interface SessionsFile {
  v: 1;
  sessions: Record<string, LocalSessionRecord>;
}

export class LocalSessionStore {
  constructor(
    private readonly filePath = getSessionsStorePath(),
    private readonly lockName = "sessions-store",
  ) {}

  private readRaw(): SessionsFile {
    if (!fs.existsSync(this.filePath)) {
      return { v: 1, sessions: {} };
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.filePath, "utf8"),
      ) as SessionsFile;
      if (parsed && parsed.sessions && typeof parsed.sessions === "object") {
        return parsed;
      }
    } catch {
      // fall through to empty
    }
    return { v: 1, sessions: {} };
  }

  private writeRaw(data: SessionsFile): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  list(): LocalSessionRecord[] {
    const raw = this.readRaw();
    return Object.values(raw.sessions).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }

  get(idOrAlias: string): LocalSessionRecord | undefined {
    const raw = this.readRaw();
    if (raw.sessions[idOrAlias]) return raw.sessions[idOrAlias];
    const withPrefix = idOrAlias.startsWith("c_")
      ? idOrAlias
      : `c_${idOrAlias}`;
    if (raw.sessions[withPrefix]) return raw.sessions[withPrefix];
    return Object.values(raw.sessions).find(
      (s) => s.alias && s.alias.toLowerCase() === idOrAlias.toLowerCase(),
    );
  }

  resolveConversationId(idOrAlias: string): string {
    const local = this.get(idOrAlias);
    if (local) return local.conversationId;
    if (/^[0-9a-f]{12,}$/i.test(idOrAlias)) return `c_${idOrAlias}`;
    return idOrAlias;
  }

  async recordTurn(input: {
    conversationId: string;
    responseId?: string;
    choiceId?: string;
    modeId?: string;
    title?: string;
    alias?: string;
  }): Promise<LocalSessionRecord> {
    return withFileLock(this.lockName, async () => {
      const data = this.readRaw();
      const now = new Date().toISOString();
      const existing = data.sessions[input.conversationId];

      // Ensure alias uniqueness across sessions if supplied.
      if (input.alias) {
        for (const rec of Object.values(data.sessions)) {
          if (
            rec.conversationId !== input.conversationId &&
            rec.alias?.toLowerCase() === input.alias.toLowerCase()
          ) {
            delete rec.alias;
          }
        }
      }

      const next: LocalSessionRecord = {
        conversationId: input.conversationId,
        alias: input.alias ?? existing?.alias,
        title: input.title ?? existing?.title,
        lastModeId: input.modeId ?? existing?.lastModeId,
        lastResponseId: input.responseId ?? existing?.lastResponseId,
        lastChoiceId: input.choiceId ?? existing?.lastChoiceId,
        turnCount: (existing?.turnCount ?? 0) + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      data.sessions[input.conversationId] = next;
      this.writeRaw(data);
      return next;
    });
  }

  async updateMetadata(
    conversationId: string,
    patch: { title?: string; alias?: string },
  ): Promise<LocalSessionRecord | null> {
    return withFileLock(this.lockName, async () => {
      const data = this.readRaw();
      const existing = data.sessions[conversationId];
      if (!existing) return null;
      if (patch.title !== undefined) existing.title = patch.title;
      if (patch.alias !== undefined) existing.alias = patch.alias;
      existing.updatedAt = new Date().toISOString();
      this.writeRaw(data);
      return existing;
    });
  }

  async remove(conversationId: string): Promise<boolean> {
    return withFileLock(this.lockName, async () => {
      const data = this.readRaw();
      if (!data.sessions[conversationId]) return false;
      delete data.sessions[conversationId];
      this.writeRaw(data);
      return true;
    });
  }
}
