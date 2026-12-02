import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { citationId } from "../trial.js";

const segmenter = new Intl.Segmenter("zh", { granularity: "sentence" });

export function sentenceBounds(text: string) {
  return [...segmenter.segment(text)].flatMap(({ segment, index }) => {
    const trimmed = segment.trim();
    return trimmed
      ? [
          {
            start: index + segment.length - segment.trimStart().length,
            end: index + segment.trimEnd().length,
          },
        ]
      : [];
  });
}

export function isExactPassage(text: string, quote: string): boolean {
  if (!quote.trim()) return false;
  if (quote === text) return true;
  const bounds = sentenceBounds(text);
  return bounds.some(({ start }, i) =>
    bounds
      .slice(i)
      .some(({ end }) => end - start === quote.length && text.startsWith(quote, start)),
  );
}

export function evidenceCatalog(messages: readonly EvalTranscriptMessage[]) {
  const starts = new Map<
    string,
    {
      ref: string;
      message: EvalTranscriptMessage;
      bounds: ReturnType<typeof sentenceBounds>;
      index?: number;
    }
  >();
  const dialogue = messages.map((message) => {
    const ref = citationId(message);
    const bounds = sentenceBounds(message.text);
    starts.set(ref, { ref, message, bounds });
    const sentences = bounds.map(({ start, end }, index) => {
      const id = `${ref}.${index + 1}`;
      starts.set(id, { ref, message, bounds, index });
      return { id, text: message.text.slice(start, end) };
    });
    return { ref, role: message.role, sentences };
  });
  return {
    dialogue,
    idsFor(role: EvalTranscriptMessage["role"], sentencesOnly = false) {
      return [...starts].flatMap(([id, entry]) =>
        entry.message.role === role && (!sentencesOnly || entry.index !== undefined) ? [id] : [],
      );
    },
    resolve(passage: unknown, through: unknown) {
      const first = typeof passage === "string" ? starts.get(passage) : undefined;
      if (!first) return;
      const { ref, message, bounds, index } = first;
      if (through === undefined || through === null) {
        return {
          ref,
          quote:
            index === undefined
              ? message.text
              : message.text.slice(bounds[index].start, bounds[index].end),
        };
      }
      const last = typeof through === "string" ? starts.get(through) : undefined;
      if (
        index === undefined ||
        last?.index === undefined ||
        last.ref !== ref ||
        last.index < index
      )
        return;
      return { ref, quote: message.text.slice(bounds[index].start, bounds[last.index].end) };
    },
  };
}
