import { z } from "zod";
import type { SyncStatus } from "../../lib/replica/contracts";
import { syncEntities } from "../../lib/replica/entities";
import type { ReplicaStorage, ReplicaGeneration } from "./storage";
import { createReplicaRepository } from "./repository";
import { createReplicaCoordinator } from "./coordinator";
import { createSyncTransport, SyncHttpError } from "./transport";
import { queueReplicaCommand, type ReadingSnapshot } from "./outbox";
import type { Library } from "../../lib/domain";
import { projectBook, projectCycle } from "../../lib/replica/projections";
import type { QueuedChange } from "./optimistic";
import { migrateLegacyDrafts } from "./conflicts";
import { withReplicaLeader } from "./leadership";
import { clearStartup } from "./startup-cache";
export async function verifiedSyncOwner(signal?: AbortSignal): Promise<string> {
  const requestSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(20000)])
    : AbortSignal.timeout(20000);
  const init: RequestInit = {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: requestSignal,
  };
  let response = await fetch("/api/sync/session", init);
  if (response.status === 401) {
    await response.body?.cancel();
    const renewed = await fetch("/api/auth/get-session", init);
    await renewed.body?.cancel();
    response = await fetch("/api/sync/session", init);
  }
  const body = await response.json();
  if (!response.ok)
    throw new SyncHttpError(
      response.status,
      body.error ?? "Google 계정으로 다시 로그인해 주세요.",
    );
  return z
    .object({ ownerId: z.string().min(1).max(128) })
    .strict()
    .parse(body).ownerId;
}
export interface RuntimeSnapshot {
  ready: boolean;
  revision: number;
  status: SyncStatus;
  authRequired: boolean;
  accessDenied: boolean;
}
const checkpointToken = (cp: ReplicaGeneration | null) =>
  cp
    ? JSON.stringify([
        cp.generation,
        cp.cursor,
        cp.localRevision ?? 0,
        cp.complete,
        ...Object.keys(syncEntities).map((entity) => {
          const e = entity as keyof typeof syncEntities;
          return [
            e,
            cp.entityRevisions?.[e] ?? "0",
            cp.entityWrites?.[e] ?? 0,
            cp.localEntityRevisions?.[e] ?? 0,
          ];
        }),
      ])
    : "";
export function createLibraryRuntime(
  owner: string,
  storage: ReplicaStorage,
  checkpoint: ReplicaGeneration | null,
) {
  const repository = createReplicaRepository(storage),
    coordinator = createReplicaCoordinator({
      owner,
      storage,
      transport: createSyncTransport("", fetch, owner),
    }),
    abort = new AbortController(),
    listeners = new Set<() => void>();
  let closed = false,
    active: Promise<SyncStatus> | null = null;
  let capabilitiesAt = 0;
  let followup: Promise<SyncStatus> | null = null;
  const channel =
    typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel("knowledge-library-replica:" + owner)
      : null;
  const changeKey = "knowledge-library-replica-change:" + owner;
  function announce() {
    if (closed) return;
    if (channel) channel.postMessage("changed");
    else if (typeof window !== "undefined") {
      try {
        localStorage.setItem(changeKey, crypto.randomUUID());
      } catch {}
    }
  }
  async function refreshLocal() {
    const cp = await storage.checkpoint(),
      entries = await storage.listOutbox(),
      partial = !cp ? await storage.deviceCopies() : null;
    if (closed) return;
    const token = checkpointToken(cp),
      changed = token !== dataToken;
    if (changed) repository.invalidate();
    dataToken = token;
    emit({
      ready: !!cp?.complete,
      revision: snapshot.revision + (changed ? 1 : 0),
      status: {
        ...snapshot.status,
        rows: cp?.rows ?? partial?.resumableRows ?? 0,
        bytes: cp?.bytes ?? partial?.resumableBytes ?? 0,
        lastSyncedAt: cp?.lastSyncedAt ?? null,
        pending: entries.filter((e) => ["pending", "sending"].includes(e.state))
          .length,
        conflicts: entries.filter((e) => e.state === "conflict").length,
        failed: entries.filter((e) => e.state === "failed").length,
      },
    });
  }
  const onChanged = () => {
    void refreshLocal().catch(() => {});
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === changeKey) onChanged();
  };
  if (channel) channel.onmessage = onChanged;
  else if (typeof window !== "undefined")
    window.addEventListener("storage", onStorage);
  let dataToken = checkpointToken(checkpoint);
  let snapshot: RuntimeSnapshot = Object.freeze({
    ready: !!checkpoint?.complete,
    revision: 0,
    status: {
      ...coordinator.getStatus(),
      rows: checkpoint?.rows ?? 0,
      bytes: checkpoint?.bytes ?? 0,
      lastSyncedAt: checkpoint?.lastSyncedAt ?? null,
    },
    authRequired: false,
    accessDenied: false,
  });
  function emit(patch: Partial<RuntimeSnapshot>) {
    if (closed) return;
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const listener of listeners) listener();
  }
  queueMicrotask(onChanged);
  const unsubscribe = coordinator.subscribe(() => {
    const status = coordinator.getStatus();
    emit({
      status:
        active && status.phase === "complete"
          ? { ...status, phase: "checking" }
          : status,
    });
  });
  function verifyOwner(actual: string) {
    if (actual !== owner)
      throw new SyncHttpError(403, "로그인한 서재 계정이 변경되었습니다.");
    emit({ authRequired: false });
  }
  function sync(options: {
    reason: string;
    rebuild?: boolean;
  }): Promise<SyncStatus> {
    if (closed)
      return Promise.reject(
        new DOMException("서재 창이 닫혔습니다.", "AbortError"),
      );
    if (active) {
      if (["server-save", "local-save"].includes(options.reason)) {
        followup ??= active.then(
          () => {
            followup = null;
            return sync(options);
          },
          (error) => {
            followup = null;
            throw error;
          },
        );
        return followup;
      }
      return active;
    }
    emit({ status: { ...snapshot.status, phase: "preparing", error: "" } });
    active = Promise.resolve()
      .then(async () => {
        try {
          if (["manual", "local-save", "server-save"].includes(options.reason))
            await storage.enableAutoSync();
          else if (!(await storage.autoSyncEnabled())) {
            const status = { ...snapshot.status, phase: "idle" as const };
            emit({ status });
            return status;
          }
          verifyOwner(await verifiedSyncOwner(abort.signal));
          let status = await coordinator.syncReplica({
            ...options,
            signal: abort.signal,
          });
          try {
            if (
              typeof localStorage !== "undefined" &&
              (await storage.checkpoint())?.complete
            ) {
              const migrated = await migrateLegacyDrafts(
                storage,
                localStorage,
                owner,
              );
              if (migrated.migrated)
                status = await coordinator.syncReplica({
                  reason: "legacy-migration",
                  signal: abort.signal,
                });
            }
          } catch {
            /* Original legacy drafts remain available if their store cannot be read. */
          }
          const cp = await storage.checkpoint(),
            token = checkpointToken(cp);
          emit({
            ready: !!cp?.complete,
            status,
            revision: snapshot.revision + (token !== dataToken ? 1 : 0),
            authRequired: false,
          });
          dataToken = token;
          announce();
          if (cp?.complete && Date.now() - capabilitiesAt > 300000) {
            capabilitiesAt = Date.now();
            void fetch("/api/sync/capabilities", {
              cache: "no-store",
              credentials: "same-origin",
              redirect: "error",
              signal: abort.signal,
            })
              .then(async (response) => {
                if (!response.ok) return;
                const v = z
                  .object({
                    ownerId: z.string(),
                    execution: z.enum(["server", "pc"]),
                    comparisonEnabled: z.boolean(),
                    workers: z
                      .array(
                        z.object({
                          key_ready: z.boolean(),
                          price_version: z.string(),
                          last_seen: z.string(),
                          name: z.string(),
                        }),
                      )
                      .max(100),
                  })
                  .strict()
                  .parse(await response.json());
                if (v.ownerId !== owner || closed) return;
                await storage.transaction((tx) =>
                  tx.putIndex(cp.generation, "online-capabilities", {
                    ...v,
                    checkedAt: new Date().toISOString(),
                  }),
                );
                emit({ revision: snapshot.revision + 1 });
              })
              .catch(() => {});
          }
          return status;
        } catch (error) {
          const accessDenied =
            error instanceof SyncHttpError && error.status === 403;
          const authRequired =
            error instanceof SyncHttpError && error.status === 401;
          emit({
            authRequired,
            accessDenied,
            ...(accessDenied ? { ready: false } : {}),
            status: {
              ...snapshot.status,
              phase:
                typeof navigator !== "undefined" && navigator.onLine === false
                  ? "offline"
                  : "error",
              error:
                error instanceof Error
                  ? error.message
                  : "동기화를 다시 시도해 주세요.",
            },
          });
          throw error;
        }
      })
      .finally(() => {
        active = null;
      });
    return active;
  }
  return {
    owner,
    storage,
    repository,
    coordinator,
    async notifyLocalChange() {
      repository.invalidate();
      const entries = await storage.listOutbox();
      dataToken = checkpointToken(await storage.checkpoint());
      emit({
        revision: snapshot.revision + 1,
        status: {
          ...snapshot.status,
          pending: entries.filter((e) =>
            ["pending", "sending"].includes(e.state),
          ).length,
          conflicts: entries.filter((e) => e.state === "conflict").length,
          failed: entries.filter((e) => e.state === "failed").length,
        },
      });
      announce();
    },
    sync,
    async pruneUnusedCopies() {
      if (active) throw Error("동기화가 끝난 뒤 다시 시도해 주세요.");
      return withReplicaLeader(
        owner,
        async ({ storage: leader }) => leader.pruneUnusedCopies(),
        { storage, signal: abort.signal },
      );
    },
    async clearDownloaded() {
      if (active) throw Error("동기화가 끝난 뒤 다시 시도해 주세요.");
      await withReplicaLeader(
        owner,
        async ({ storage: leader }) => leader.clearDownloaded(),
        { storage, signal: abort.signal },
      );
      try {
        clearStartup(localStorage, owner);
      } catch {}
      await refreshLocal();
      announce();
    },
    async withPendingReading(library: Library): Promise<Library> {
      const cycles = new Map(library.cycles.map((c) => [c.id, c]));
      const books = new Map(library.books.map((b) => [b.id, b]));
      for (const entry of (await storage.listOutbox()).sort(
        (a, b) => a.order - b.order,
      )) {
        const change = entry.command as QueuedChange;
        const deleting = ["deleteReading", "deleteCompletion"].includes(
          change.body.type,
        );
        const existing = deleting ? cycles.get(change.result.id) : undefined;
        if (existing && existing.version >= change.result.version) continue;
        for (const effect of change.effects ?? []) {
          if (
            effect.entity === "library_cycles" &&
            effect.after &&
            (cycles.has(effect.after.id) ||
              (change.body.type === "startReading" &&
                books.has(effect.after.book_id)))
          )
            cycles.set(effect.after.id, projectCycle(effect.after));
          if (effect.entity === "library_cycles" && !effect.after && deleting)
            cycles.delete(change.result.id);
          if (
            ["startReading", "deleteReading"].includes(change.body.type) &&
            effect.entity === "library_books" &&
            effect.after
          ) {
            const book = books.get(effect.after.id);
            if (book && book.version < effect.after.version)
              books.set(book.id, { ...book, ...projectBook(effect.after) });
          }
        }
      }
      return {
        ...library,
        books: [...books.values()],
        cycles: [...cycles.values()],
      };
    },
    async queue(
      path: string,
      body: unknown,
      readingSnapshot?: ReadingSnapshot,
    ) {
      const result = await queueReplicaCommand({
        storage,
        repository,
        path,
        body,
        readingSnapshot,
      });
      const pending = await storage.listOutbox();
      emit({
        revision: snapshot.revision + 1,
        status: {
          ...snapshot.status,
          pending: pending.filter((e) =>
            ["pending", "sending"].includes(e.state),
          ).length,
        },
      });
      void sync({ reason: "local-save" }).catch(() => {});
      announce();
      return result;
    },
    verifyOwner,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    requireAuthentication() {
      emit({ authRequired: true });
    },
    close() {
      closed = true;
      abort.abort();
      channel?.close();
      if (typeof window !== "undefined")
        window.removeEventListener("storage", onStorage);
      unsubscribe();
      repository.close();
      storage.close();
      listeners.clear();
    },
  };
}
export type LibraryRuntime = ReturnType<typeof createLibraryRuntime>;
