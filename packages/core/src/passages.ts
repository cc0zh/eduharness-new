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
