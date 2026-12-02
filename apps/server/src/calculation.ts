/** Pure arithmetic, not JavaScript evaluation. Supports decimals, powers and parentheses. */
export function verifyCalculation(expression: string, expected: string) {
  const value = evaluate(expression);
  const target = evaluate(expected);
  return { value, matches: Math.abs(value - target) <= 1e-10 * Math.max(1, Math.abs(target)) };
}

const precedence: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 };

function evaluate(source: string): number {
  const invalid = () =>
    new Error("Expected finite arithmetic using +, -, *, /, ^ and parentheses.");
  if (source.length > 256) throw invalid();
  const text = source.replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-");
  const tokens = text.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|\S/gi) ?? [];
  let index = 0;
  function parse(minimum: number): number {
    const token = tokens[index++];
    let left: number;
    if (token === "+" || token === "-") left = (token === "-" ? -1 : 1) * parse(3);
    else if (token === "(") {
      left = parse(1);
      if (tokens[index++] !== ")") throw invalid();
    } else if (token && /^[\d.]/.test(token)) left = Number(token);
    else throw invalid();
    for (;;) {
      const op = tokens[index];
      const priority = op ? precedence[op] : undefined;
      if (!priority || priority < minimum) break;
      index++;
      const right = parse(priority + (op === "^" ? 0 : 1));
      if (op === "+") left += right;
      else if (op === "-") left -= right;
      else if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else left **= right;
    }
    if (!Number.isFinite(left)) throw invalid();
    return left;
  }
  const value = parse(1);
  if (index !== tokens.length) throw invalid();
  return value;
}
