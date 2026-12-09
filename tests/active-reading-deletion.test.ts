import { expect, it } from "vitest";
import type { Command } from "../src/lib/domain";
import { testDatabase } from "./helpers/database";
import { createLibraryStore } from "../src/server/library-store";
import { sqlSyncTransport } from "./helpers/sync-transport";
import { createMemoryReplica } from "../src/client/replica/memory-storage";
import { bootstrapReplica } from "../src/client/replica/bootstrap";
import { createReplicaRepository } from "../src/client/replica/repository";
import { queueReplicaCommand } from "../src/client/replica/outbox";
import { createReplicaCoordinator } from "../src/client/replica/coordinator";
import { createLibraryRuntime } from "../src/client/replica/runtime";
import { projectLibrarySave } from "../src/client/replica/save-projection";

const queue = "책 대기열";
const command = (type: string, payload: unknown) => ({
  requestId: crypto.randomUUID(),
  type,
  payload,
});

it("cancels reading atomically, restoring only a queue actually removed at that start, including legacy starts and offline sync", async () => {
  const f = await testDatabase();
  const owner = "cancel-reading";
  const store = createLibraryStore(f.db);
  const send = (cmd: Command, who = owner) => store.mutate(who, cmd);
  const storage = createMemoryReplica(owner),
    second = createMemoryReplica(owner);
  const repo = createReplicaRepository(storage),
    secondRepo = createReplicaRepository(second);
  const transport = sqlSyncTransport(f.db, owner);
  try {
    await send(command("createShelf", { name: "연구" }));
    await send(command("createShelf", { name: "새 책장" }));
    const book = await send(
      command("addBook", {
        title: "대기열 책",
        formats: ["paper"],
        bookshelves: [queue, "연구"],
      }),
    );
    const completed = await send(command("startReading", { bookId: book.id }));
    await send(
      command("completeReading", {
        id: completed.id,
        expectedVersion: 1,
        completedOn: "2026-11-01",
      }),
    );
    let b = (await store.snapshot(owner)).books.find((x) => x.id === book.id)!;
    await send(
      command("editBook", {
        ...b,
        expectedVersion: b.version,
        bookshelves: [queue, "연구"],
      }),
    );
    const reading = await send(command("startReading", { bookId: book.id }));
    // An older start has no explicit queue metadata. Recover its own start audit only.
    await f.db.query("UPDATE library_cycles SET source_data=NULL WHERE id=$1", [
      reading.id,
    ]);
    const progressed = await send(
      command("updateProgress", {
        id: reading.id,
        expectedVersion: 1,
        currentPage: 20,
      }),
    );
    b = (await store.snapshot(owner)).books.find((x) => x.id === book.id)!;
    await send(
      command("editBook", {
        ...b,
        expectedVersion: b.version,
        bookshelves: ["연구", "새 책장"],
      }),
    );
    const ordinary = await send(
      command("addBook", {
        title: "일반 소장책",
        formats: ["paper"],
        bookshelves: ["연구"],
      }),
    );
    const plainCycle = await send(
      command("startReading", { bookId: ordinary.id }),
    );
    const note = await send(
      command("addNote", {
        bookId: book.id,
        title: "보존",
        content: "메모",
        kind: "note",
      }),
    );
    const before = await store.snapshot(owner);
    const deleteCmd = command("deleteReading", {
      id: reading.id,
      expectedVersion: progressed.version,
    });
    await expect(
      send(command("deleteReading", { id: reading.id, expectedVersion: 1 })),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      send(command("deleteReading", { id: completed.id, expectedVersion: 2 })),
    ).rejects.toMatchObject({ status: 409 });
    await expect(send(deleteCmd, "other-owner")).rejects.toMatchObject({
      status: 404,
    });
    await bootstrapReplica({ owner, storage, transport });
    await bootstrapReplica({ owner, storage: second, transport });
    const optimistic = await queueReplicaCommand({
      storage,
      repository: repo,
      path: "/api/library",
      body: deleteCmd,
    });
    expect(optimistic.book.bookshelves).toEqual(["연구", "새 책장", queue]);
    expect(await repo.raw("library_cycles", reading.id)).toBeUndefined();
    expect((await repo.raw("library_books", book.id))?.bookshelves).toEqual(
      optimistic.book.bookshelves,
    );
    const projected = projectLibrarySave(before, deleteCmd, optimistic);
    expect(projected.cycles.some((c) => c.id === reading.id)).toBe(false);
    expect(projected.books.find((x) => x.id === book.id)?.bookshelves).toEqual(
      optimistic.book.bookshelves,
    );
    const runtime = createLibraryRuntime(
      owner,
      storage,
      await storage.checkpoint(),
    );
    const pending = await runtime.withPendingReading(before);
    expect(pending.cycles.some((c) => c.id === reading.id)).toBe(false);
    expect(pending.books.find((x) => x.id === book.id)?.bookshelves).toEqual(
      optimistic.book.bookshelves,
    );
    const newerView = {
      ...before,
      cycles: before.cycles.map((c) =>
        c.id === reading.id ? { ...c, version: progressed.version + 1 } : c,
      ),
    };
    expect(
      (await runtime.withPendingReading(newerView)).cycles.find(
        (c) => c.id === reading.id,
      )?.version,
    ).toBe(progressed.version + 1);
    expect(
      (
        await createReplicaCoordinator({
          owner,
          storage,
          transport,
        }).syncReplica({ reason: "reconnect" })
      ).conflicts,
    ).toBe(0);
    await createReplicaCoordinator({
      owner,
      storage: second,
      transport,
    }).syncReplica({ reason: "startup" });
    expect(await secondRepo.raw("library_cycles", reading.id)).toBeUndefined();
    expect(
      (await secondRepo.raw("library_books", book.id))?.bookshelves,
    ).toEqual(optimistic.book.bookshelves);
    const saved = await store.snapshot(owner);
    expect(saved.cycles.map((c) => c.id).sort()).toEqual(
      [completed.id, plainCycle.id].sort(),
    );
    expect(saved.notes.some((n) => n.id === note.id)).toBe(true);
    expect(saved.books.find((x) => x.id === book.id)?.bookshelves).toEqual(
      optimistic.book.bookshelves,
    );
    expect(await send({ ...deleteCmd, entityId: reading.id })).toMatchObject({
      id: reading.id,
      version: progressed.version + 1,
      book: optimistic.book,
    });
    expect(await store.snapshot(owner)).toEqual(saved);
    const history = await store.revisions(owner, reading.id);
    expect(history.at(-1)).toMatchObject({
      action: "deleteReading",
      before: { id: reading.id, status: "reading" },
      after: null,
    });
    await send(
      command("deleteReading", { id: plainCycle.id, expectedVersion: 1 }),
    );
    expect(
      (await store.snapshot(owner)).books.find((x) => x.id === ordinary.id),
    ).toEqual(saved.books.find((x) => x.id === ordinary.id));
    // A newer reading started from the queue has explicit provenance even without legacy audit.
    const newer = await send(command("startReading", { bookId: book.id }));
    expect(
      (
        await f.db.query("SELECT source_data FROM library_cycles WHERE id=$1", [
          newer.id,
        ])
      ).rows[0].source_data,
    ).toEqual({ readingStart: { removedFromQueue: true } });
    // Remove the old start audit in this isolated test to prove new starts no longer depend on it.
    await f.db.query(
      "DELETE FROM library_revisions WHERE owner_id=$1 AND entity_id=$2 AND action='startReading'",
      [owner, book.id],
    );
    await send(command("deleteReading", { id: newer.id, expectedVersion: 1 }));
    expect(
      (await store.snapshot(owner)).books.find((x) => x.id === book.id)
        ?.bookshelves,
    ).toEqual(optimistic.book.bookshelves);
    runtime.close();
  } finally {
    repo.close();
    secondRepo.close();
    await f.pg.close();
  }
});
