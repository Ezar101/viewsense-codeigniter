import { classTypeName } from '../php/names';
import { arrayShape, MIXED, phpType, splitTopLevel, unionTypes, type PhpType } from './phpType';

/** Resolves a class name written in a docblock to its fully qualified name. */
export type ClassNameResolver = (name: string) => string;

/** Docblock type keywords and the name we use for them. */
const KEYWORDS: Readonly<Record<string, string>> = {
  array: 'array',
  bool: 'bool',
  boolean: 'bool',
  callable: 'callable',
  double: 'float',
  false: 'bool',
  float: 'float',
  int: 'int',
  integer: 'int',
  iterable: 'iterable',
  mixed: 'mixed',
  null: 'null',
  object: 'object',
  resource: 'mixed',
  string: 'string',
  true: 'bool',
  void: 'null',
};

/** Generic types whose last parameter is the type of their items: `array<int, Product>`. */
const LIST_TYPES = new Set(['array', 'list', 'non-empty-array', 'non-empty-list', 'iterable']);

/**
 * Keywords that mean "the class the method is called on" (late static binding). They're kept as
 * `static` and replaced when the method is called. `self` is the class of the docblock itself.
 */
const STATIC_TYPES = new Set(['static', '$this']);

/**
 * Reads a PHPDoc type such as `?Product`, `Product[]|null`, `array<int, Product>` or
 * `\App\Entities\Product` and returns it as a `PhpType`.
 * `selfClass` is the fully qualified name of the class for `self`, `static` and `$this`.
 */
export function parseDocType(
  text: string,
  resolveClass: ClassNameResolver,
  selfClass: string | null,
): PhpType {
  const trimmed = text.trim();
  if (trimmed === '') {
    return MIXED;
  }
  return unionTypes(
    ...splitTopLevel(trimmed, '|').map((part) => parseSingle(part, resolveClass, selfClass)),
  );
}

function parseSingle(
  text: string,
  resolveClass: ClassNameResolver,
  selfClass: string | null,
): PhpType {
  if (text.startsWith('?')) {
    return unionTypes(parseSingle(text.slice(1), resolveClass, selfClass), phpType('null'));
  }
  if (text.startsWith('(') && text.endsWith(')')) {
    return parseDocType(text.slice(1, -1), resolveClass, selfClass);
  }
  if (text.endsWith('[]')) {
    return arrayOf(parseSingle(text.slice(0, -2), resolveClass, selfClass));
  }

  const generic = /^([\w\\-]+)<(.+)>$/.exec(text);
  if (generic?.[1] !== undefined && generic[2] !== undefined) {
    const base = generic[1].toLowerCase();
    if (LIST_TYPES.has(base)) {
      const itemType = splitTopLevel(generic[2], ',').at(-1) ?? '';
      return arrayOf(parseDocType(itemType, resolveClass, selfClass));
    }
    // `Collection<Product>`: keep the class, drop its parameters.
    return parseSingle(generic[1], resolveClass, selfClass);
  }

  const lower = text.toLowerCase();
  if (lower === 'self') {
    return selfClass === null ? MIXED : phpType(classTypeName(selfClass));
  }
  if (STATIC_TYPES.has(lower)) {
    return selfClass === null ? MIXED : phpType('static');
  }
  const keyword = KEYWORDS[lower];
  if (keyword !== undefined) {
    return phpType(keyword);
  }
  const shape = /^(?:array|list|non-empty-array|non-empty-list)\{([\s\S]*)\}$/i.exec(text);
  if (shape?.[1] !== undefined) {
    return parseShape(shape[1], resolveClass, selfClass);
  }
  if (!/^\\?[A-Za-z_][\w\\]*$/.test(text)) {
    // Other advanced syntax, e.g. `callable(int): string` or `'a'|'b'`.
    return MIXED;
  }
  return phpType(classTypeName(resolveClass(text)));
}

/**
 * Reads the inside of an array shape: `0: string, 1: int`, `id: int, name?: string` or
 * `string, int` (the keys are then 0, 1...).
 */
function parseShape(
  body: string,
  resolveClass: ClassNameResolver,
  selfClass: string | null,
): PhpType {
  const entries = splitTopLevel(body, ',').map((entry, index): [string, PhpType] => {
    const [key, typeText] = splitShapeEntry(entry);
    const name =
      key === null ? String(index) : key.replace(/\?$/, '').replace(/^['"](.*)['"]$/, '$1');
    return [name, parseDocType(typeText, resolveClass, selfClass)];
  });
  return entries.length === 0 ? phpType('array') : phpType(arrayShape(entries));
}

/** `name?: string` gives `['name?', 'string']`, `string` gives `[null, 'string']`. */
function splitShapeEntry(entry: string): [string | null, string] {
  let depth = 0;
  for (let index = 0; index < entry.length; index += 1) {
    const char = entry.charAt(index);
    if ('<({['.includes(char)) {
      depth += 1;
    } else if ('>)}]'.includes(char)) {
      depth -= 1;
    } else if (char === ':' && depth === 0 && entry.charAt(index + 1) !== ':') {
      return [entry.slice(0, index).trim(), entry.slice(index + 1).trim()];
    }
  }
  return [null, entry.trim()];
}

/** `Product` gives `Product[]`. Items of unknown type give a plain `array`. */
export function arrayOf(itemType: PhpType): PhpType {
  if (itemType.includes('mixed')) {
    return phpType('array');
  }
  return phpType(...itemType.map((name) => `${name}[]`));
}
