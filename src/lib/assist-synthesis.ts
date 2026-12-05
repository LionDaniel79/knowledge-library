import { z } from "zod";
import { MAX_ANALYSIS_NOTES } from "./assist-selection";
export const assistModels = {
  "gpt-6-luna": {
    name: "GPT-6 Luna · 균형",
    input: 100n,
    cached: 10n,
    write: 125n,
    output: 500n,
  },
  "gpt-6.1-sol": {
    name: "GPT-6.1 Sol",
    input: 2000n,
    cached: 100n,
    write: 2500n,
    output: 10000n,
  },
  "gpt-6.2-sol": {
    name: "GPT-6.2 Sol · 깊은 검토",
    input: 2000n,
    cached: 100n,
    write: 2500n,
    output: 10000n,
  },
} as const;
export const assistModelSchema = z.enum([
  "gpt-6-luna",
  "gpt-6.1-sol",
  "gpt-6.2-sol",
]);
export type AssistModel = z.infer<typeof assistModelSchema>;
export const selectableAssistModels = ["gpt-6-luna", "gpt-6.2-sol"] as const;
export function upgradeAssistModel(model: AssistModel): AssistModel {
  return model === "gpt-6.1-sol" ? "gpt-6.2-sol" : model;
}
export const writingContextSchema = z
  .object({
    boardId: z.string().uuid(),
    title: z.string().max(300),
    request: z.enum(["ideas", "titles", "materials"]),
    targetChapterId: z.string().uuid().nullable(),
    chapters: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            order: z.number().int().positive(),
            title: z.string().max(300),
            text: z.string().max(20000),
            noteIds: z.array(z.string().uuid()).max(5000),
          })
          .strict(),
      )
      .max(500),
    visibleNoteIds: z.array(z.string().uuid()).max(10000),
    candidateNoteIds: z.array(z.string().uuid()).max(1000),
  })
  .strict();
export type WritingContext = z.infer<typeof writingContextSchema>;
export const noteFieldResultSchema = z
  .object({
    title: z.string().trim().min(1).max(200).nullable(),
    topic: z.string().trim().min(1).max(80).nullable(),
    tags: z.array(z.string().trim().min(1).max(40)).max(8),
  })
  .strict();
export const editorContextSchema = z
  .object({
    kind: z.enum(["note", "connection", "bundle"]),
    id: z.string().min(1).max(20000),
    noteIds: z.array(z.string().uuid()).min(1).max(MAX_ANALYSIS_NOTES),
    fields: z
      .object({
        kind: z.enum([
          "thought",
          "note",
          "highlight",
          "review",
          "claim",
          "evidence",
          "counterargument",
          "reflection",
        ]),
        missing: z
          .array(z.enum(["title", "topic", "tags"]))
          .min(1)
          .max(3),
      })
      .strict()
      .optional(),
    draft: z
      .object({
        content: z
          .string()
          .min(1)
          .max(8000)
          .refine((v) => !!v.trim()),
      })
      .strict()
      .optional(),
  })
  .strict();
export type EditorContext = z.infer<typeof editorContextSchema>;
export const synthesisFocusSchema = z.enum([
  "all",
  "note_connection",
  "topic_connection",
  "new_topic",
  "writing_idea",
  "editor_title",
  "connection_title",
  "thought_bundle",
  "thought_bundle_title",
]);
export const synthesisTopicSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(80),
    description: z.string().max(500),
    version: z.number().int().positive(),
    noteIndices: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(MAX_ANALYSIS_NOTES - 1),
      )
      .max(MAX_ANALYSIS_NOTES),
  })
  .strict();
export const synthesisEvidenceSchema = z
  .object({
    sourceIndex: z
      .number()
      .int()
      .min(0)
      .max(MAX_ANALYSIS_NOTES - 1),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    quote: z.string().min(1).max(2000),
  })
  .strict();
export const synthesisConnectionSchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
    sourceIndices: z.tuple([
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
    ]),
    title: z.string().max(300),
    reason: z.string().max(2000),
  })
  .strict();
export const synthesisBundleSchema = z
  .object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
    title: z.string().max(300),
    description: z.string().max(2000),
    noteIndices: z
      .array(z.number().int().nonnegative())
      .min(2)
      .max(MAX_ANALYSIS_NOTES),
  })
  .strict();
export const synthesisResultSchema = z
  .object({
    suggestions: z
      .array(
        z
          .object({
            kind: z.enum([
              "editor_title",
              "note_connection",
              "topic_connection",
              "new_topic",
              "writing_idea",
              "connection_title",
              "thought_bundle",
              "thought_bundle_title",
            ]),
            title: z.string().trim().min(1).max(200),
            reason: z.string().trim().min(1).max(2000),
            sourceIndices: z
              .array(
                z
                  .number()
                  .int()
                  .min(0)
                  .max(MAX_ANALYSIS_NOTES - 1),
              )
              .min(1)
              .max(MAX_ANALYSIS_NOTES),
            topicIds: z.array(z.string().uuid()).max(2),
            bundleId: z.string().uuid().nullable().optional(),
            outline: z.array(z.string().trim().min(1).max(150)).max(12),
            evidence: z.array(synthesisEvidenceSchema).min(1).max(24),
            noteFields: noteFieldResultSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();
export type SynthesisResult = z.infer<typeof synthesisResultSchema>;
export type SynthesisTopic = z.infer<typeof synthesisTopicSchema>;
export function validSynthesis(
  payload: {
    sources: { source: { kind: string; id: string }; text: string }[];
    topics: SynthesisTopic[];
    focus: string;
    editorContext?: EditorContext;
    recordsOnly?: boolean;
    existingConnections?: z.infer<typeof synthesisConnectionSchema>[];
    existingBundles?: z.infer<typeof synthesisBundleSchema>[];
  },
  output: SynthesisResult,
) {
  const ids = new Set(payload.sources.map((s) => s.source.id));
  if (
    ids.size !== payload.sources.length ||
    payload.sources.some((s) => s.source.kind !== "note")
  )
    return false;
  const topics = new Map(payload.topics.map((t) => [t.id, t]));
  return output.suggestions.every((s) => {
    if (payload.focus !== "all" && payload.focus !== s.kind) return false;
    if (
      payload.existingConnections &&
      ![
        "note_connection",
        "editor_title",
        "connection_title",
        "thought_bundle",
        "thought_bundle_title",
      ].includes(s.kind)
    )
      return false;
    if (
      new Set(s.sourceIndices).size !== s.sourceIndices.length ||
      s.sourceIndices.some((i) => !payload.sources[i])
    )
      return false;
    const evidenceSources = new Set<number>();
    for (const e of s.evidence) {
      if (
        !s.sourceIndices.includes(e.sourceIndex) ||
        e.start >= e.end ||
        payload.sources[e.sourceIndex]?.text.slice(e.start, e.end) !== e.quote
      )
        return false;
      evidenceSources.add(e.sourceIndex);
    }
    if (s.sourceIndices.some((i) => !evidenceSources.has(i))) return false;
    if (s.kind === "editor_title") {
      const fields = payload.editorContext?.fields,
        values = s.noteFields;
      if (fields) {
        if (
          !values ||
          (!fields.missing.includes("title") && values.title !== null) ||
          (!fields.missing.includes("topic") && values.topic !== null) ||
          (!fields.missing.includes("tags") && values.tags.length > 0) ||
          new Set(values.tags).size !== values.tags.length
        )
          return false;
      } else if (values) return false;
      return (
        !!payload.editorContext &&
        !s.topicIds.length &&
        !s.bundleId &&
        !s.outline.length &&
        s.sourceIndices.length === payload.editorContext.noteIds.length &&
        s.sourceIndices.every((i) =>
          payload.editorContext!.noteIds.includes(payload.sources[i].source.id),
        )
      );
    }
    if (payload.editorContext && s.kind === "note_connection") {
      const members = s.sourceIndices.filter((i) =>
        payload.editorContext!.noteIds.includes(payload.sources[i].source.id),
      );
      if (members.length !== 1) return false;
    }
    if (
      payload.recordsOnly &&
      payload.focus === "all" &&
      s.kind !== "note_connection"
    )
      return false;
    if (s.kind === "note_connection")
      return (
        s.sourceIndices.length === 2 &&
        !s.topicIds.length &&
        !s.outline.length &&
        !s.bundleId &&
        !(payload.existingConnections ?? []).some((c) =>
          c.sourceIndices.every((i) => s.sourceIndices.includes(i)),
        )
      );
    if (s.kind === "connection_title")
      return (
        s.sourceIndices.length === 2 &&
        !s.topicIds.length &&
        !s.outline.length &&
        !s.bundleId &&
        (payload.existingConnections ?? []).some((c) =>
          c.sourceIndices.every((i) => s.sourceIndices.includes(i)),
        )
      );
    if (s.kind === "thought_bundle")
      return (
        s.sourceIndices.length >= 2 &&
        !s.topicIds.length &&
        !s.outline.length &&
        !s.bundleId
      );
    if (s.kind === "thought_bundle_title")
      return (
        s.sourceIndices.length >= 2 &&
        !s.topicIds.length &&
        !s.outline.length &&
        !!s.bundleId &&
        (payload.existingBundles ?? []).some(
          (b) =>
            b.id === s.bundleId &&
            s.sourceIndices.every((i) => b.noteIndices.includes(i)),
        )
      );
    if (s.kind === "topic_connection")
      return (
        s.sourceIndices.length >= 2 &&
        s.topicIds.length === 2 &&
        s.topicIds[0] !== s.topicIds[1] &&
        s.topicIds.every((id) => topics.has(id)) &&
        s.sourceIndices.some(
          (i) =>
            topics.get(s.topicIds[0])!.noteIndices.includes(i) &&
            s.sourceIndices.some(
              (j) =>
                j !== i && topics.get(s.topicIds[1])!.noteIndices.includes(j),
            ),
        ) &&
        !s.outline.length
      );
    if (s.topicIds.length) return false;
    if (s.kind === "new_topic")
      return (
        s.title.length <= 80 && s.sourceIndices.length >= 2 && !s.outline.length
      );
    return s.sourceIndices.length >= 2 && s.outline.length > 0;
  });
}
