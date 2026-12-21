export function fuzzyMatch(text: string, query: string): { score: number; indices: number[] } | null {
  const qChars = Array.from(query.trim().toLowerCase());
  if (qChars.length === 0) return { score: 0, indices: [] };
  const hayChars = Array.from(text.toLowerCase());

  // Exact contiguous codepoint match
  for (let start = 0; start <= hayChars.length - qChars.length; start++) {
    let allEq = true;
    for (let j = 0; j < qChars.length; j++) {
      if (hayChars[start + j] !== qChars[j]) {
        allEq = false;
        break;
      }
    }
    if (allEq) {
      const indices = Array.from({ length: qChars.length }, (_, i) => start + i);
      return { score: (start === 0 ? 120 : 80) - start, indices };
    }
  }

  let qi = 0;
  let score = 0;
  let streak = 0;
  const indices: number[] = [];
  for (let i = 0; i < hayChars.length && qi < qChars.length; i++) {
    if (hayChars[i] === qChars[qi]) {
      indices.push(i);
      streak += 1;
      score += 5 + streak * 3 + (i === 0 ? 10 : 0);
      qi += 1;
    } else {
      streak = 0;
    }
  }
  return qi === qChars.length ? { score, indices } : null;
}

export function HighlightedText({ text, indices }: { text: string; indices?: number[] }) {
  if (!indices || indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {Array.from(text).map((ch, idx) =>
        set.has(idx) ? (
          <mark
            key={idx}
            style={{
              background: "var(--tvx-accent-soft)",
              color: "var(--tvx-accent)",
              borderRadius: 2,
              padding: "0 1px",
            }}
          >
            {ch}
          </mark>
        ) : (
          <span key={idx}>{ch}</span>
        )
      )}
    </>
  );
}
