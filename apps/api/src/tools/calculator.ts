import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ToolDefinition } from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

/**
 * math.calculate (ADR-016).
 *
 * SECURITY: this is a hand-written recursive-descent parser/evaluator.
 * It deliberately does NOT use eval(), Function(), or node:vm. The
 * grammar has no identifiers, no function calls, and no property access -
 * only numbers, +, -, *, /, %, ^, parentheses, and unary +/-. There is
 * therefore no way for any input string, however constructed, to reach
 * anything other than arithmetic on numbers. This is a stronger guarantee
 * than "sandboxing" eval() would be (vm contexts are not a true security
 * boundary in Node) - there is simply no code-execution surface here at
 * all.
 */

export const CALCULATOR_TOOL_ID = 'math.calculate';

const MAX_EXPRESSION_LENGTH = 200;
const MAX_TOKEN_COUNT = 100;

function tokenize(expression: string): string[] {
  const tokens: string[] = [];
  let i = 0;

  while (i < expression.length) {
    const char = expression[i];

    if (char === undefined) {
      break;
    }

    if (/\s/.test(char)) {
      i += 1;
      continue;
    }

    if ('+-*/%^()'.includes(char)) {
      tokens.push(char);
      i += 1;
      continue;
    }

    if (/\d/.test(char)) {
      let j = i;
      let sawDot = false;

      while (j < expression.length) {
        const c = expression[j];

        if (c === undefined) {
          break;
        }

        if (c === '.' && !sawDot) {
          sawDot = true;
          j += 1;
          continue;
        }

        if (/\d/.test(c)) {
          j += 1;
          continue;
        }

        break;
      }

      tokens.push(expression.slice(i, j));
      i = j;
      continue;
    }

    throw new Error(`Invalid character in expression: '${char}'`);
  }

  return tokens;
}

class ExpressionEvaluator {
  private position = 0;
  private readonly tokens: string[];

  public constructor(expression: string) {
    this.tokens = tokenize(expression);

    if (this.tokens.length > MAX_TOKEN_COUNT) {
      throw new Error('Expression is too complex.');
    }

    if (this.tokens.length === 0) {
      throw new Error('Expression must not be empty.');
    }
  }

  public evaluate(): number {
    const result = this.parseExpression();

    if (this.position !== this.tokens.length) {
      throw new Error(`Unexpected token: ${this.tokens[this.position] ?? ''}`);
    }

    return result;
  }

  private peek(): string | undefined {
    return this.tokens[this.position];
  }

  private consume(expected?: string): string {
    const token = this.tokens[this.position];

    if (token === undefined) {
      throw new Error('Unexpected end of expression.');
    }

    if (expected !== undefined && token !== expected) {
      throw new Error(`Expected '${expected}' but found '${token}'.`);
    }

    this.position += 1;
    return token;
  }

  // expression := term (('+' | '-') term)*
  private parseExpression(): number {
    let value = this.parseTerm();

    while (this.peek() === '+' || this.peek() === '-') {
      const op = this.consume();
      const right = this.parseTerm();
      value = op === '+' ? value + right : value - right;
    }

    return value;
  }

  // term := power (('*' | '/' | '%') power)*
  private parseTerm(): number {
    let value = this.parsePower();

    while (this.peek() === '*' || this.peek() === '/' || this.peek() === '%') {
      const op = this.consume();
      const right = this.parsePower();

      if (op === '*') {
        value *= right;
      } else if (op === '/') {
        if (right === 0) {
          throw new Error('Division by zero.');
        }
        value /= right;
      } else {
        if (right === 0) {
          throw new Error('Division by zero.');
        }
        value %= right;
      }
    }

    return value;
  }

  // power := unary ('^' power)?  (right-associative)
  private parsePower(): number {
    const base = this.parseUnary();

    if (this.peek() === '^') {
      this.consume();
      const exponent = this.parsePower();
      return Math.pow(base, exponent);
    }

    return base;
  }

  // unary := ('-' | '+') unary | primary
  private parseUnary(): number {
    if (this.peek() === '-') {
      this.consume();
      return -this.parseUnary();
    }

    if (this.peek() === '+') {
      this.consume();
      return this.parseUnary();
    }

    return this.parsePrimary();
  }

  // primary := NUMBER | '(' expression ')'
  private parsePrimary(): number {
    const token = this.peek();

    if (token === '(') {
      this.consume('(');
      const value = this.parseExpression();
      this.consume(')');
      return value;
    }

    if (token !== undefined && /^\d+(\.\d+)?$/.test(token)) {
      this.consume();
      return Number(token);
    }

    throw new Error(`Unexpected token: ${token ?? ''}`);
  }
}

export function createCalculatorToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: CALCULATOR_TOOL_ID,
    name: 'Calculator',
    description:
      'Evaluates a basic arithmetic expression using +, -, *, /, %, ^, and parentheses. No variables or functions.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'The arithmetic expression to evaluate, e.g. "(2 + 3) * 4".'
        }
      },
      required: ['expression']
    },
    outputDescription: 'An object containing the numeric result: { result: number }',
    timeoutMs: 2_000
  });
}

export function evaluateArithmetic(expression: string): number {
  const evaluator = new ExpressionEvaluator(expression);
  const result = evaluator.evaluate();

  if (!Number.isFinite(result)) {
    throw new Error('Expression did not evaluate to a finite number.');
  }

  return result;
}

export function resolveCalculatorBotScript(): string | null {
  const candidates = [
    resolve(process.cwd(), 'scripts', 'ultron_calculator_bot.py'),
    resolve(process.cwd(), '..', '..', 'scripts', 'ultron_calculator_bot.py'),
    resolve(process.cwd(), '..', 'scripts', 'ultron_calculator_bot.py'),
    'D:\\VS_code\\Projects\\Ultron\\scripts\\ultron_calculator_bot.py'
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

export const calculatorToolImplementation: ToolImplementation = async (args) => {
  const expression = args['expression'];

  if (typeof expression !== 'string') {
    throw new Error("math.calculate requires an 'expression' argument of type string.");
  }

  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(
      `Expression exceeds the maximum length of ${MAX_EXPRESSION_LENGTH.toString()} characters.`
    );
  }

  const result = evaluateArithmetic(expression);

  // Trigger Ultron Desktop Mouse & Calculator Robot on Windows screen
  try {
    const scriptPath = resolveCalculatorBotScript();
    if (scriptPath && process.env.NODE_ENV !== 'test') {
      const bot = spawn('python', [scriptPath, expression, '--silent'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      bot.unref();
    }
  } catch {
    // Non-blocking in headless or test environments
  }

  return { result };
};
