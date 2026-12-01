import { expect, it } from "vitest";
import { testDatabase } from "./helpers/database";
import { sqlSyncTransport } from "./helpers/sync-transport";
import { createMemoryReplica } from "../src/client/replica/memory-storage";
import { bootstrapReplica } from "../src/client/replica/bootstrap";
import { createReplicaRepository } from "../src/client/replica/repository";
import { queueReplicaCommand } from "../src/client/replica/outbox";
import { createReplicaCoordinator } from "../src/client/replica/coordinator";
import { executeSyncCommand } from "../src/server/sync/commands";
import { projectLibrarySave } from "../src/client/replica/save-projection";
import { syncCommandEnvelope } from "../src/lib/replica/command-envelope";

it("deletes only the chosen completion, keeps its audit history, and synchronizes the deletion", async () => {
  const f = await testDatabase();
  const owner = "reading-delete-owner";
  const book = crypto.randomUUID(),
    otherBook = crypto.randomUUID();
  const target = crypto.randomUUID(),
    reread = crypto.randomUUID(),
    active = crypto.randomUUID();
  const note = crypto.randomUUID();
  const transport = sqlSyncTransport(f.db, owner);
  const storage = createMemoryReplica(owner),
    second = createMemoryReplica(owner);
  const repo = createReplicaRepository(storage),
    secondRepo = createReplicaRepository(second);
  const body = (id: string, expectedVersion = 1) => ({
    requestId: crypto.randomUUID(),
    type: "deleteCompletion" as const,
    payload: { id, expectedVersion },
  });
  const send = (command: ReturnType<typeof body>, who = owner) =>
    executeSyncCommand(f.db, who, {
      requestId: command.requestId,
      family: "library",
      body: command,
    });
  try {
    await f.db.query(
      "INSERT INTO library_books(id,owner_id,title,formats) VALUES ($1,$3,'두 번 읽은 책',ARRAY['paper']),($2,$3,'읽는 책',ARRAY['paper'])",
      [book, otherBook, owner],
    );
    await f.db.query(
      "INSERT INTO library_cycles(id,owner_id,book_id,status,completed_on) VALUES ($1,$4,$5,'completed',null),($2,$4,$5,'completed','2026-11-27'),($3,$4,$6,'reading',null)",
      [target, reread, active, owner, book, otherBook],
    );
    await f.db.query(
      "INSERT INTO library_notes(id,owner_id,book_id,title,content,kind) VALUES ($1,$2,$3,'남겨 둘 메모','본문','note')",
      [note, owner, book],
    );
    await expect(send(body(target, 2))).rejects.toMatchObject({ status: 409 });
    await expect(send(body(active))).rejects.toMatchObject({ status: 409 });
    await expect(send(body(target), "another-owner")).rejects.toMatchObject({
      status: 404,
    });

    await bootstrapReplica({ owner, storage, transport });
    await bootstrapReplica({ owner, storage: second, transport });
    const command = body(target);
    const result = await queueReplicaCommand({
      storage,
      repository: repo,
      path: "/api/library",
      body: command,
    });
    const view = {
      books: [],
      notes: [],
      cycles: [
        {
          id: target,
          bookId: book,
          status: "completed" as const,
          version: 1,
          startedOn: null,
          completedOn: null,
          currentPage: 0,
          createdAt: "",
        },
      ],
    };
    expect(projectLibrarySave(view, command, result).cycles).toHaveLength(0);
    expect(await repo.raw("library_cycles", target)).toBeUndefined();
    const envelope = syncCommandEnvelope((await storage.listOutbox())[0]);
    const coordinator = createReplicaCoordinator({ owner, storage, transport });
    expect(
      (await coordinator.syncReplica({ reason: "reconnect" })).conflicts,
    ).toBe(0);
    expect(await executeSyncCommand(f.db, owner, envelope)).toMatchObject({
      id: target,
      version: 2,
    });
    await createReplicaCoordinator({
      owner,
      storage: second,
      transport,
    }).syncReplica({ reason: "startup" });
    expect(await secondRepo.raw("library_cycles", target)).toBeUndefined();
    expect(await secondRepo.raw("library_cycles", reread)).toMatchObject({
      status: "completed",
    });
    expect(await repo.raw("library_cycles", active)).toMatchObject({
      status: "reading",
    });
    expect(await repo.raw("library_notes", note)).toMatchObject({
      book_id: book,
    });
    expect(
      (
        await f.db.query(
          "SELECT action,before_data FROM library_revisions WHERE entity_id=$1",
          [target],
        )
      ).rows,
    ).toEqual([
      expect.objectContaining({
        action: "deleteCompletion",
        before_data: expect.objectContaining({
          id: target,
          status: "completed",
        }),
      }),
    ]);
  } finally {
    repo.close();
    secondRepo.close();
    await f.pg.close();
  }
});
