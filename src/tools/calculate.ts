import { z } from "zod";
import { defineTool, nonEmptyText } from "./tool";

const MAX_EXPRESSION_CHARS = 256;
const MAX_TOKENS = 128;
const TOKEN = /\d+(?:\.\d*)?|\.\d+|\*\*|[()+\-*/%]/g;

type Operator = {
  precedence: number;
  rightAssociative?: boolean;
  apply: (left: number, right: number) => number;
};

const OPERATORS = new Map<string | undefined, Operator>([
  ["+", { precedence: 1, apply: (left, right) => left + right }],
  ["-", { precedence: 1, apply: (left, right) => left - right }],
  ["*", { precedence: 2, apply: (left, right) => left * right }],
  ["/", { precedence: 2, apply: (left, right) => left / right }],
  ["%", { precedence: 2, apply: (left, right) => left % right }],
  [
    "**",
    {
      precedence: 4,
      rightAssociative: true,
      apply: (left, right) => left ** right,
    },
  ],
]);
/** A sign binds less tightly than a power: -2**2 is -4. */
const SIGN_PRECEDENCE = 3;

function tokenize(expression: string): string[] {
  const tokens = expression.match(TOKEN) ?? [];
  if (
    expression.length > MAX_EXPRESSION_CHARS ||
    tokens.length > MAX_TOKENS ||
    tokens.join("") !== expression.replace(/\s/g, "")
  )
    throw new Error("Only basic arithmetic expressions are allowed.");
  return tokens;
}

/** Evaluates while parsing, by precedence climbing. */
function evaluate(expression: string): number {
  const tokens = tokenize(expression);
  let position = 0;

  const parseOperand = (): number => {
    const token = tokens[position++];
    if (token === "+") return parseExpression(SIGN_PRECEDENCE);
    if (token === "-") return -parseExpression(SIGN_PRECEDENCE);
    if (token === "(") {
      const value = parseExpression(0);
      if (tokens[position++] !== ")")
        throw new Error("Missing closing parenthesis.");
      return value;
    }
    const number = Number(token);
    if (!Number.isFinite(number)) throw new Error("Expected a number.");
    return number;
  };

  /** Reads as long as operators bind at least as tightly as `minPrecedence`. */
  const parseExpression = (minPrecedence: number): number => {
    let value = parseOperand();
    while (true) {
      const operator = OPERATORS.get(tokens[position]);
      if (!operator || operator.precedence < minPrecedence) return value;
      position++;
      const right = parseExpression(
        operator.precedence + (operator.rightAssociative ? 0 : 1),
      );
      value = operator.apply(value, right);
    }
  };

  const result = parseExpression(0);
  if (position !== tokens.length || !Number.isFinite(result))
    throw new Error("Expression did not produce a finite number.");
  return result;
}

export const calculate = defineTool({
  name: "calculate",
  readOnly: true,
  description:
    "Evaluate a basic arithmetic expression, including parentheses and powers.",
  input: z.object({ expression: nonEmptyText("Arithmetic expression.") }),
  run: async ({ expression }) => String(evaluate(expression)),
});
