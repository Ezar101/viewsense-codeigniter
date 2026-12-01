import { identifierName, isNode, nodeArray, stringValue, type PhpNode } from '../php/ast';
import type { ClassIndex } from '../php/classIndex';
import { classTypeName, type NameContext } from '../php/names';
import { arrayOf } from './docType';
import { knownFunctionType } from './knownFunctions';
import { elementTypeOf, itemTypeOf, MIXED, phpType, unionTypes, type PhpType } from './phpType';

export interface InferenceContext {
  readonly names: NameContext;
  /** Classes of the project, to read property and method types. */
  readonly classes: ClassIndex;
  /** Type of a local variable known at this point, e.g. `$product`. */
  variableType(name: string): PhpType | undefined;
}

/** PHP keywords that can be used as a type and keep their own name. */
const BUILTIN_TYPES = new Set([
  'array',
  'bool',
  'callable',
  'false',
  'float',
  'int',
  'iterable',
  'mixed',
  'null',
  'object',
  'string',
  'true',
  'void',
]);

const CAST_TYPES: Readonly<Record<string, string>> = {
  int: 'int',
  integer: 'int',
  bool: 'bool',
  boolean: 'bool',
  float: 'float',
  double: 'float',
  real: 'float',
  string: 'string',
  binary: 'string',
  array: 'array',
  object: 'object',
  unset: 'null',
};

const BOOLEAN_OPERATORS = new Set([
  '==',
  '===',
  '!=',
  '!==',
  '<>',
  '<',
  '>',
  '<=',
  '>=',
  '&&',
  '||',
  'and',
  'or',
  'xor',
  'instanceof',
]);

/**
 * `static` as a return type means "the class the method is called on": `Service_model` for
 * `$this->service->findOneBy()`, even though `findOneBy()` is declared in `MY_Model`. It stays
 * as `static` in the class index and is replaced when the method is called.
 */
const STATIC_TYPE = phpType('static');

/** Guesses the type of a PHP expression. Returns `mixed` when it can't tell. */
export function inferType(node: PhpNode, context: InferenceContext): PhpType {
  switch (node.kind) {
    case 'string':
    case 'encapsed':
    case 'nowdoc':
      return phpType('string');
    case 'number':
      return phpType(isFloatLiteral(node.value) ? 'float' : 'int');
    case 'boolean':
      return phpType('bool');
    case 'nullkeyword':
      return phpType('null');
    case 'array':
      return inferArrayLiteral(node, context);
    case 'name':
      // A constant, e.g. `ORDER_STATE` from `define('ORDER_STATE', [...])`.
      return typeof node.name === 'string'
        ? (context.classes.constantType(node.name) ?? MIXED)
        : MIXED;
    case 'cast':
      return phpType(CAST_TYPES[String(node.type)] ?? 'mixed');
    case 'new':
      return inferNew(node, context);
    case 'variable':
      return inferVariable(node, context);
    case 'propertylookup':
    case 'nullsafepropertylookup':
      return inferProperty(node, context);
    case 'call':
      return inferCall(node, context);
    case 'staticlookup':
      return inferClassConstant(node, context);
    case 'offsetlookup':
      return inferOffset(node, context);
    case 'retif':
      return inferTernary(node, context);
    case 'bin':
      return inferBinary(node, context);
    case 'unary':
      return inferUnary(node, context);
    default:
      return MIXED;
  }
}

/**
 * Reads a declared type: a parameter or property type such as `?int`, `Product|null`.
 * `nullable` is true for the `?Type` form.
 */
export function typeFromDeclaration(
  typeNode: unknown,
  nullable: boolean,
  context: InferenceContext,
): PhpType {
  if (!isNode(typeNode)) {
    return MIXED;
  }
  const declared = readDeclaredType(typeNode, context);
  return nullable ? unionTypes(declared, phpType('null')) : declared;
}

function readDeclaredType(node: PhpNode, context: InferenceContext): PhpType {
  if (node.kind === 'uniontype') {
    return unionTypes(...nodeArray(node.types).map((type) => readDeclaredType(type, context)));
  }
  if (node.kind === 'typereference' && typeof node.name === 'string') {
    const name = node.name.toLowerCase();
    if (name === 'self') {
      return classType(context.names.currentClass);
    }
    if (name === 'static') {
      // Late static binding: replaced by the class the method is called on, see memberType().
      return STATIC_TYPE;
    }
    return phpType(BUILTIN_TYPES.has(name) ? name : 'mixed');
  }
  return classType(context.names.resolveClass(node));
}

function inferVariable(node: PhpNode, context: InferenceContext): PhpType {
  if (typeof node.name !== 'string') {
    return MIXED;
  }
  if (node.name === 'this') {
    return classType(context.names.currentClass);
  }
  return context.variableType(node.name) ?? MIXED;
}

/** `$this->products`, `$product->category`, `$order?->customer`. */
function inferProperty(node: PhpNode, context: InferenceContext): PhpType {
  const property = identifierName(node.offset);
  if (property === null || !isNode(node.what)) {
    return MIXED;
  }

  const type = isThis(node.what)
    ? thisPropertyType(property, context)
    : memberType(inferType(node.what, context), (className) =>
        context.classes.propertyType(className, property),
      );
  return node.kind === 'nullsafepropertylookup' ? unionTypes(type, phpType('null')) : type;
}

/**
 * A property of `$this`. Outside a known class (a CodeIgniter 3 view, where `$this` is the
 * loader), or for a property the class doesn't declare, CodeIgniter 3 gives access to what the
 * loader loaded.
 */
function thisPropertyType(property: string, context: InferenceContext): PhpType {
  const className = context.names.currentClass;
  const declared =
    className === null ? undefined : context.classes.propertyType(className, property);
  return declared ?? context.classes.instanceProperty(property) ?? MIXED;
}

/** Method calls (`$model->find()`), static calls (`Product::make()`) and `model()`. */
function inferCall(node: PhpNode, context: InferenceContext): PhpType {
  const what = node.what;
  if (!isNode(what)) {
    return MIXED;
  }

  if (what.kind === 'name') {
    return inferFunctionCall(identifierName(what), nodeArray(node.arguments), context);
  }

  const method = identifierName(what.offset);
  if (method === null || !isNode(what.what)) {
    return MIXED;
  }
  if (what.kind === 'staticlookup') {
    return inferStaticCall(what.what, method, context);
  }
  if (what.kind === 'propertylookup' || what.kind === 'nullsafepropertylookup') {
    const type = memberType(inferType(what.what, context), (className) =>
      context.classes.methodReturnType(className, method),
    );
    return what.kind === 'nullsafepropertylookup' ? unionTypes(type, phpType('null')) : type;
  }
  return MIXED;
}

/** Return type of a function call: `model()`, a project helper, or a known PHP or CI function. */
function inferFunctionCall(
  name: string | null,
  args: PhpNode[],
  context: InferenceContext,
): PhpType {
  if (name === null) {
    return MIXED;
  }
  if (name.toLowerCase() === 'model') {
    return inferModelCall(args, context);
  }
  // A project helper first: CodeIgniter 3 lets MY_ helpers replace the built-in ones.
  return context.classes.functionReturnType(name) ?? knownFunctionType(name) ?? MIXED;
}

/** CodeIgniter 4 `model('ProductModel')` and `model(ProductModel::class)` give the model. */
function inferModelCall(args: PhpNode[], context: InferenceContext): PhpType {
  const argument = args[0];
  if (argument === undefined) {
    return MIXED;
  }

  if (argument.kind === 'staticlookup' && identifierName(argument.offset) === 'class') {
    return isNode(argument.what) ? classType(context.names.resolveClass(argument.what)) : MIXED;
  }

  const text = stringValue(argument);
  if (text === null) {
    return MIXED;
  }
  if (text.includes('\\')) {
    return classType(text.replace(/^\\/, ''));
  }
  const found = context.classes.findByShortName(text);
  return classType(found?.name ?? null);
}

/**
 * Applies a member lookup to each class of a type. `null` alternatives are ignored, as a call on
 * them would fail anyway. Returns `mixed` as soon as one alternative is unknown.
 */
function memberType(
  receiver: PhpType,
  lookup: (className: string) => PhpType | undefined,
): PhpType {
  const types: PhpType[] = [];
  for (const alternative of receiver) {
    if (alternative === 'null') {
      continue;
    }
    const type = isClassName(alternative) ? lookup(alternative) : undefined;
    if (type === undefined) {
      return MIXED;
    }
    types.push(bindStatic(type, alternative));
  }
  return types.length === 0 ? MIXED : unionTypes(...types);
}

/**
 * `Product::make()`, `self::featured()`, `parent::make()`. PHP forwards the calling class through
 * `self::`, `parent::` and `static::`, so `static` then means the class of the current code.
 */
function inferStaticCall(target: PhpNode, method: string, context: InferenceContext): PhpType {
  const className = context.names.resolveClass(target);
  if (className === null) {
    return MIXED;
  }
  const type = context.classes.methodReturnType(className, method);
  if (type === undefined) {
    return MIXED;
  }
  const forwards = ['selfreference', 'parentreference', 'staticreference'].includes(target.kind);
  const calledClass = forwards ? (context.names.currentClass ?? className) : className;
  return bindStatic(type, classTypeName(calledClass));
}

/** Replaces `static` (and `static[]`) with the class a method is called on. */
function bindStatic(type: PhpType, className: string): PhpType {
  return phpType(
    ...type.map((name) =>
      name === 'static' ? className : name === 'static[]' ? `${className}[]` : name,
    ),
  );
}

/** An array written in the code: `['a', 'b']` gives `string[]`, mixed values give `array`. */
function inferArrayLiteral(node: PhpNode, context: InferenceContext): PhpType {
  const values = nodeArray(node.items)
    .map((item) => (item.kind === 'entry' ? item.value : item))
    .filter(isNode)
    .filter((value) => value.kind !== 'noop');
  if (values.length === 0) {
    return phpType('array');
  }
  const itemType = unionTypes(...values.map((value) => inferType(value, context)));
  // One item type only: `string|int` items would wrongly give `string[]|int[]`.
  return itemType.length === 1 ? arrayOf(itemType) : phpType('array');
}

/** `Product::class`, `self::ITEMS_PER_PAGE`, `Order_model::STATUS_PAID`. */
function inferClassConstant(node: PhpNode, context: InferenceContext): PhpType {
  const constant = identifierName(node.offset);
  if (constant === 'class') {
    return phpType('string');
  }
  const className = isNode(node.what) ? context.names.resolveClass(node.what) : null;
  if (constant === null || className === null) {
    return MIXED;
  }
  return context.classes.classConstantType(className, constant) ?? MIXED;
}

function isThis(node: PhpNode): boolean {
  return node.kind === 'variable' && node.name === 'this';
}

/** `$pair[0]`, `$row['name']`, or `$products[$i]` for any element of a list. */
function inferOffset(node: PhpNode, context: InferenceContext): PhpType {
  if (!isNode(node.what)) {
    return MIXED;
  }
  const arrayType = inferType(node.what, context);
  const offset = node.offset;
  const key =
    stringValue(offset) ??
    (isNode(offset) && offset.kind === 'number' && typeof offset.value === 'string'
      ? offset.value
      : null);
  return key === null ? itemTypeOf(arrayType) : elementTypeOf(arrayType, key);
}

function isClassName(type: string): boolean {
  // Array shapes (`array{...}`) and lists (`Product[]`) have no members to look up.
  return (
    !type.endsWith('[]') && !type.includes('{') && type !== 'static' && !BUILTIN_TYPES.has(type)
  );
}

function inferNew(node: PhpNode, context: InferenceContext): PhpType {
  return isNode(node.what) ? classType(context.names.resolveClass(node.what)) : MIXED;
}

function inferTernary(node: PhpNode, context: InferenceContext): PhpType {
  // `$a ?: $b` has no true branch: the value is then the test itself.
  const whenTrue = isNode(node.trueExpr) ? node.trueExpr : node.test;
  if (!isNode(whenTrue) || !isNode(node.falseExpr)) {
    return MIXED;
  }
  return unionTypes(inferType(whenTrue, context), inferType(node.falseExpr, context));
}

function inferBinary(node: PhpNode, context: InferenceContext): PhpType {
  const operator = String(node.type);
  if (operator === '.') {
    return phpType('string');
  }
  if (BOOLEAN_OPERATORS.has(operator)) {
    return phpType('bool');
  }
  if (operator === '??' && isNode(node.left) && isNode(node.right)) {
    // When the left side is null, `??` returns the right side instead.
    const left = inferType(node.left, context).filter((name) => name !== 'null');
    return unionTypes(left, inferType(node.right, context));
  }
  return MIXED;
}

function inferUnary(node: PhpNode, context: InferenceContext): PhpType {
  if (node.type === '!') {
    return phpType('bool');
  }
  if ((node.type === '-' || node.type === '+') && isNode(node.what)) {
    return inferType(node.what, context);
  }
  return MIXED;
}

function classType(fullyQualifiedName: string | null): PhpType {
  return fullyQualifiedName === null ? MIXED : phpType(classTypeName(fullyQualifiedName));
}

function isFloatLiteral(value: unknown): boolean {
  const text = String(value).toLowerCase();
  if (text.startsWith('0x') || text.startsWith('0b')) {
    return false;
  }
  return /[.e]/.test(text);
}
