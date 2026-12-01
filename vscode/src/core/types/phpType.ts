/**
 * A PHP type as a sorted list of alternatives, e.g. `['int', 'string', 'null']` for
 * `int|string|null`. Class names are written the way a view without a namespace sees them:
 * `Product` for a global class, `\App\Entities\Product` for a namespaced one.
 */
export type PhpType = readonly string[];

export const MIXED: PhpType = ['mixed'];

/** Builds a type from one or more alternatives, e.g. `phpType('string', 'null')`. */
export function phpType(...names: string[]): PhpType {
  return normalize(names);
}

/** Combines types: `string` and `null` give `string|null`. Anything with `mixed` stays `mixed`. */
export function unionTypes(...types: PhpType[]): PhpType {
  return normalize(types.flat());
}

/**
 * Type of the items of an array type, e.g. for `foreach`: `Product[]` gives `Product`, and an
 * array shape `array{0: string, 1: int}` gives `int|string`. `null` is ignored (a loop over null
 * doesn't run). Anything else gives `mixed`.
 */
export function itemTypeOf(type: PhpType): PhpType {
  const items: PhpType[] = [];
  for (const name of type) {
    if (name === 'null') {
      continue;
    }
    const entries = shapeEntries(name);
    if (entries !== null) {
      items.push(...entries.map(([, entryType]) => entryType));
    } else if (name.endsWith('[]')) {
      items.push(phpType(name.slice(0, -2)));
    } else {
      return MIXED;
    }
  }
  return items.length === 0 ? MIXED : unionTypes(...items);
}

/**
 * Type of one element of an array type: `$pair[0]` with `array{0: string, 1: int}` gives
 * `string`, `$list[3]` with `Product[]` gives `Product`. Unknown keys give `mixed`.
 */
export function elementTypeOf(type: PhpType, key: string): PhpType {
  const elements: PhpType[] = [];
  for (const name of type) {
    if (name === 'null') {
      continue;
    }
    const entries = shapeEntries(name);
    const entry = entries?.find(([entryKey]) => entryKey === key);
    if (entry !== undefined) {
      elements.push(entry[1]);
    } else if (entries === null && name.endsWith('[]')) {
      elements.push(phpType(name.slice(0, -2)));
    } else {
      return MIXED;
    }
  }
  return elements.length === 0 ? MIXED : unionTypes(...elements);
}

/**
 * An array shape written the PHPStan and Psalm way, which Intelephense and PhpStorm read too:
 * `array{0: string, 1: int}` or `array{id: int, name: string}`.
 */
export function arrayShape(entries: readonly (readonly [string, PhpType])[]): string {
  const parts = entries.map(([key, type]) => `${formatShapeKey(key)}: ${formatType(type)}`);
  return `array{${parts.join(', ')}}`;
}

/** The entries of an array shape written by `arrayShape()`, or `null` for another type. */
export function shapeEntries(name: string): [string, PhpType][] | null {
  const body = /^array\{([\s\S]*)\}$/.exec(name)?.[1];
  if (body === undefined) {
    return null;
  }
  return splitTopLevel(body, ',').map((entry) => {
    const colon = entry.indexOf(':');
    const key = entry
      .slice(0, colon)
      .trim()
      .replace(/^'(.*)'$/, '$1');
    const types = splitTopLevel(entry.slice(colon + 1), '|');
    return [key, phpType(...types)];
  });
}

/** Splits on a separator that isn't inside brackets: `array<int, A>|B` on `|`. */
export function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (const char of text) {
    if ('<({['.includes(char)) {
      depth += 1;
    } else if ('>)}]'.includes(char)) {
      depth -= 1;
    }
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current.trim());
  return parts.filter((part) => part !== '');
}

function formatShapeKey(key: string): string {
  return /^(\d+|[A-Za-z_]\w*)$/.test(key) ? key : `'${key.replace(/'/g, "\\'")}'`;
}

export function isMixed(type: PhpType): boolean {
  return type.includes('mixed');
}

export function formatType(type: PhpType): string {
  return type.length === 0 ? 'mixed' : type.join('|');
}

function normalize(names: string[]): PhpType {
  let unique = [...new Set(names)];
  if (unique.length === 0 || unique.includes('mixed')) {
    return MIXED;
  }
  // `Product[]|array` usually means "a list of products, or an empty `[]`": keep the precise
  // part, which is what gives completion on the items.
  if (
    unique.includes('array') &&
    unique.some((name) => name.endsWith('[]') || name.startsWith('array{'))
  ) {
    unique = unique.filter((name) => name !== 'array');
  }

  // Alphabetical order keeps the generated block stable, with `null` always last.
  return unique.sort((a, b) => {
    if (a === 'null' || b === 'null') {
      return a === 'null' ? 1 : -1;
    }
    return a.localeCompare(b);
  });
}
