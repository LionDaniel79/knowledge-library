"use client";

import { useRef, useState } from "react";
import type { Command, ReadingCycle } from "@/lib/domain";
import { Modal } from "./modal";

export function ReadingCompletionDelete({
  cycle,
  bookTitle,
  preview,
  onSave,
  onClose,
}: {
  cycle: ReadingCycle;
  bookTitle?: string;
  preview: boolean;
  onSave: (command: Command) => Promise<void>;
  onClose: () => void;
}) {
  const active = cycle.status === "reading";
  const requestId = useRef<string | null>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);

  async function remove() {
    if (preview || stale || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    requestId.current ??= crypto.randomUUID();
    try {
      await onSave({
        requestId: requestId.current,
        type: active ? "deleteReading" : "deleteCompletion",
        payload: { id: cycle.id, expectedVersion: cycle.version },
      });
    } catch (cause) {
      const status = (cause as { status?: number } | null)?.status;
      setStale(status === 404 || status === 409);
      setError(
        cause instanceof TypeError
          ? "연결 상태를 확인한 뒤 다시 시도해 주세요."
          : cause instanceof Error
            ? cause.message
            : "독서 기록을 삭제하지 못했습니다.",
      );
      return;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    onClose();
  }

  return (
    <Modal
      title={active ? "독서 기록 삭제" : "완독 기록 삭제"}
      onClose={onClose}
      canClose={!busy}
    >
      <p>
        {bookTitle && (
          <>
            <strong>{bookTitle}</strong>
            {" · "}
          </>
        )}
        {active
          ? "읽는 중인 독서 기록"
          : (cycle.completedOn ?? "날짜 미입력") + " 완독 기록"}
        을 삭제할까요?
      </p>
      <p className="form-hint">
        {active
          ? "이 회차의 읽기 진행 정보만 삭제합니다. 읽기 시작 전 책 대기열에 있었다면 대기열로 돌아가며, 아니면 소장 도서에 그대로 남습니다. 책과 메모, 다른 독서 기록은 유지됩니다."
          : "이 회차의 별점도 함께 삭제됩니다. 책과 메모, 다른 독서 기록은 그대로 남습니다."}
      </p>
      {preview && (
        <p className="form-hint">미리보기에서는 삭제할 수 없습니다.</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="detail-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onClose}
        >
          취소
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || stale || preview}
          onClick={() => void remove()}
        >
          {busy ? "삭제 중…" : "기록 삭제"}
        </button>
      </div>
    </Modal>
  );
}
