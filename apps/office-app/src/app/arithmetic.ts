import type { ToolResult } from '@aotui/sdk';

const places = 6;
const decimalPattern = '^[+-]?(?:0|[1-9][0-9]{0,14})(?:\\.[0-9]{1,6})?$';
const decimal = new RegExp(decimalPattern);
const operations = ['sum', 'difference', 'product'] as const;

export const arithmeticSchema = { type: 'object', properties: {
  calculations: { type: 'array', minItems: 1, maxItems: 16, items: {
    type: 'object', additionalProperties: false, required: ['label', 'operation', 'operands'],
    properties: {
      label: { type: 'string', minLength: 1, maxLength: 80 },
      operation: { type: 'string', enum: operations,
        description: 'Sum adds the operands. Difference subtracts the second from the first. Product multiplies two operands.' },
      operands: { type: 'array', minItems: 2, maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 23 },
        description: 'Plain decimal strings with up to six decimal places, without grouping separators or units. Difference and product take exactly two operands.' },
    },
  } },
}, required: ['calculations'], additionalProperties: false } as const;

function scaledInteger(input: string): bigint {
  const [whole, fraction = ''] = input.replace(/^[+-]/u, '').split('.');
  const value = BigInt(whole + fraction.padEnd(places, '0'));
  return input.startsWith('-') ? -value : value;
}

function decimalText(value: bigint, scale: number): string {
  const sign = value < 0n ? '-' : '';
  const digits = String(value < 0n ? -value : value).padStart(scale + 1, '0');
  const fraction = digits.slice(-scale).replace(/0+$/u, '');
  return sign + digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

export function calculate(input: { calculations: readonly {
  label: string; operation: typeof operations[number]; operands: readonly string[];
}[] }): ToolResult {
  const results: { label: string; value: string }[] = [];
  for (const { label, operation, operands } of input.calculations) {
    if (operands.some(value => !decimal.test(value)) || (operation !== 'sum' && operands.length !== 2)) {
      return { success: false, error: { code: 'INVALID_INPUT', message: 'Use decimal operands and exactly two values for a difference or product.' } };
    }
    const values = operands.map(scaledInteger);
    const value = operation === 'sum' ? values.reduce((sum, item) => sum + item, 0n)
      : operation === 'difference' ? values[0] - values[1]
        : values[0] * values[1];
    results.push({ label, value: decimalText(value, operation === 'product' ? places * 2 : places) });
  }
  return { success: true, data: { results } };
}
