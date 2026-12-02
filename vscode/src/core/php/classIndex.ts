import { arrayOf } from '../types/docType';
import { phpType, unionTypes, type PhpType } from '../types/phpType';
import { classTypeName } from './names';

/** What ViewSense knows about one class of the project. */
export interface ClassInfo {
  /** Fully qualified name without the leading backslash, e.g. `App\Models\ProductModel`. */
  readonly name: string;
  readonly parent: string | null;
  /** Type of each property, e.g. `products` to `Product_model`. */
  readonly properties: ReadonlyMap<string, PhpType>;
  /** Return type of each method, keyed by its lowercase name (PHP method names ignore case). */
  readonly methods: ReadonlyMap<string, PhpType>;
  /** CodeIgniter 4 model `$returnType`, e.g. `\App\Entities\Product`, or `null` if not set. */
  readonly modelReturnType: PhpType | null;
  /** Type of each class constant, e.g. `ITEMS_PER_PAGE` to `int`. */
  readonly constants: ReadonlyMap<string, PhpType>;
}

/**
 * Base models outside the project (in `vendor/`), with the type their `find()` gives when the
 * model doesn't set `$returnType`. CodeIgniter's own default is `array`; Shield's user model
 * returns its `User` entity.
 */
const CODEIGNITER_4_MODEL_BASES: Readonly<Record<string, string>> = {
  'codeigniter\\model': 'array',
  'codeigniter\\shield\\models\\usermodel': '\\CodeIgniter\\Shield\\Entities\\User',
};

/** Properties every CodeIgniter 4 model has, declared in the framework. */
const CODEIGNITER_4_MODEL_PROPERTIES: Readonly<Record<string, string>> = {
  pager: '\\CodeIgniter\\Pager\\Pager',
};

/** The framework base model a chain of project classes ends with, or `null`. */
function modelBaseOf(chain: ClassInfo[]): string | null {
  const parent = key(chain.at(-1)?.parent ?? '');
  if (parent in CODEIGNITER_4_MODEL_BASES) {
    return parent;
  }
  // Shield's other models (groups, permissions, logins...) are CodeIgniter models too.
  return parent.startsWith('codeigniter\\shield\\models\\') ? 'codeigniter\\model' : null;
}

/** CodeIgniter 4 model methods that return the model itself, so calls can be chained. */
const MODEL_CHAIN_METHODS = new Set([
  'select',
  'where',
  'orwhere',
  'wherein',
  'wherenotin',
  'like',
  'orlike',
  'join',
  'groupby',
  'having',
  'orderby',
  'limit',
  'offset',
  'withdeleted',
  'onlydeleted',
]);

/** CodeIgniter 3's default `$config['subclass_prefix']`, for classes such as `MY_Session`. */
const CI3_DEFAULT_SUBCLASS_PREFIX = 'MY_';

/** Libraries and drivers in CodeIgniter 3's `system/libraries`, by lowercase name. */
const CI3_SYSTEM_LIBRARIES: ReadonlyMap<string, string> = new Map(
  [
    'Cache',
    'Calendar',
    'Cart',
    'Email',
    'Encrypt',
    'Encryption',
    'Form_validation',
    'FTP',
    'Image_lib',
    'Migration',
    'Pagination',
    'Parser',
    'Profiler',
    'Session',
    'Table',
    'Trackback',
    'Typography',
    'Unit_test',
    'Upload',
    'User_agent',
    'Xmlrpc',
    'Xmlrpcs',
    'Zip',
  ].map((name) => [name.toLowerCase(), `CI_${name}`]),
);

/** Guards against `class A extends B` / `class B extends A` loops in broken code. */
const MAX_PARENTS = 32;

/**
 * Classes of a project, to find the type of a property or of a method's return value.
 *
 * Several classes can share a name: CodeIgniter 3 loads one controller per request, so
 * `controllers/admin/Review.php` and `controllers/customer/Review.php` can both declare `Review`.
 * The index keeps them all, follows the parents of each, and merges what they say.
 */
export class ClassIndex {
  private readonly classes = new Map<string, ClassInfo[]>();
  /**
   * CodeIgniter 3 adds what `$this->load->model()` and `->library()` load to the
   * CodeIgniter instance, so any controller, model or view can reach it through `$this`.
   */
  private readonly instanceProperties = new Map<string, PhpType>();
  /** Libraries loaded under each property name, e.g. `session` to `session`. */
  private readonly libraries = new Map<string, Set<string>>();
  /** `$config['subclass_prefix']` values, one per environment that sets it. */
  private readonly subclassPrefixes = new Set<string>();
  /** Return types of the project's own functions (helpers), keyed by lowercase short name. */
  private readonly functions = new Map<string, PhpType>();
  /** Types of global constants (`define()` and `const`), keyed by short name. */
  private readonly constants = new Map<string, PhpType>();

  /** A constant declared twice (e.g. in two environments) gets the union of its types. */
  addConstant(name: string, type: PhpType): void {
    const short = name.split('\\').at(-1) ?? name;
    const known = this.constants.get(short);
    this.constants.set(short, known === undefined ? type : unionTypes(known, type));
  }

  /** Type of a global constant such as `ORDER_STATE`. Constant names are case-sensitive. */
  constantType(name: string): PhpType | undefined {
    return this.constants.get(name.split('\\').at(-1) ?? name);
  }

  /** Type of a class constant such as `self::ITEMS_PER_PAGE`, looking in parent classes too. */
  classConstantType(className: string, constant: string): PhpType | undefined {
    return mergeChains(this.chainsOf(className), (chain) => {
      for (const info of chain) {
        const type = info.constants.get(constant);
        if (type !== undefined) {
          return type;
        }
      }
      return undefined;
    });
  }

  add(info: ClassInfo): void {
    const known = this.classes.get(key(info.name)) ?? [];
    this.classes.set(key(info.name), [...known, info]);
  }

  addFunction(name: string, returnType: PhpType): void {
    this.functions.set(shortName(name), returnType);
  }

  /**
   * Return type of a project function. Functions are matched by their short name: PHP falls back
   * to the global function when a namespace has none, and CodeIgniter helpers are global.
   */
  functionReturnType(name: string): PhpType | undefined {
    return this.functions.get(shortName(name));
  }

  addInstanceProperty(name: string, type: PhpType): void {
    const known = this.instanceProperties.get(name);
    this.instanceProperties.set(name, known === undefined ? type : unionTypes(known, type));
  }

  /**
   * A CodeIgniter 3 library, e.g. `form_validation` reached as `$this->form_validation`. Its class
   * is resolved once every file is read, because it depends on the classes of the project.
   */
  addLibrary(property: string, library: string): void {
    const known = this.libraries.get(property) ?? new Set<string>();
    known.add(library);
    this.libraries.set(property, known);
  }

  /** CodeIgniter 3's `$config['subclass_prefix']`, e.g. `App_` for an `App_Session` extension. */
  addSubclassPrefix(prefix: string): void {
    this.subclassPrefixes.add(prefix);
  }

  instanceProperty(name: string): PhpType | undefined {
    const types = [
      ...[...(this.libraries.get(name) ?? [])].map((library) =>
        phpType(classTypeName(this.libraryClass(library))),
      ),
      ...[this.instanceProperties.get(name)].filter((type) => type !== undefined),
    ];
    return types.length === 0 ? undefined : types.reduce((all, type) => unionTypes(all, type));
  }

  /**
   * The class CodeIgniter 3 creates for a library: your `MY_Session` extension (with your
   * `subclass_prefix`), your own class, your replacement `CI_Session`, then the framework class.
   */
  private libraryClass(library: string): string {
    const name = library.charAt(0).toUpperCase() + library.slice(1);
    const prefixes =
      this.subclassPrefixes.size === 0 ? [CI3_DEFAULT_SUBCLASS_PREFIX] : [...this.subclassPrefixes];
    const candidates = [...prefixes.map((prefix) => `${prefix}${name}`), name, `CI_${name}`];
    const own = candidates.find((candidate) => this.classes.has(key(candidate)));
    return own ?? CI3_SYSTEM_LIBRARIES.get(library.toLowerCase()) ?? name;
  }

  /**
   * Accepts a type name as written in a `PhpType`, e.g. `\App\Models\ProductModel`. With several
   * classes of that name, gives the first one.
   */
  find(name: string): ClassInfo | undefined {
    return this.classes.get(key(name))?.[0];
  }

  /**
   * Finds a class by its short name, as `model('ProductModel')` does in CodeIgniter 4.
   * Returns `null` when no class or several classes have that name.
   */
  findByShortName(shortName: string): ClassInfo | null {
    const wanted = shortName.toLowerCase();
    const matches = this.allClasses().filter(
      (info) => (info.name.split('\\').at(-1) ?? '').toLowerCase() === wanted,
    );
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }

  /** Type of a property, looking in parent classes too. */
  propertyType(className: string, property: string): PhpType | undefined {
    return mergeChains(this.chainsOf(className), (chain) => {
      for (const info of chain) {
        const type = info.properties.get(property);
        if (type !== undefined) {
          return type;
        }
      }
      const frameworkProperty = CODEIGNITER_4_MODEL_PROPERTIES[property];
      return frameworkProperty !== undefined && modelBaseOf(chain) !== null
        ? phpType(frameworkProperty)
        : undefined;
    });
  }

  /** Return type of a method, looking in parent classes and in CodeIgniter 4 models. */
  methodReturnType(className: string, method: string): PhpType | undefined {
    const name = method.toLowerCase();
    return mergeChains(this.chainsOf(className), (chain) => {
      for (const info of chain) {
        const type = info.methods.get(name);
        if (type !== undefined) {
          return type;
        }
      }
      const base = modelBaseOf(chain);
      if (base !== null) {
        return modelMethodType(chain, name, base);
      }
      return undefined;
    });
  }

  /** Everything CodeIgniter 3 loaded into its instance, by property name. */
  get loadedProperties(): ReadonlyMap<string, PhpType> {
    const names = new Set([...this.instanceProperties.keys(), ...this.libraries.keys()]);
    const properties = new Map<string, PhpType>();
    for (const name of names) {
      const type = this.instanceProperty(name);
      if (type !== undefined) {
        properties.set(name, type);
      }
    }
    return properties;
  }

  /** Classes that extend `ancestor`, directly or through other project classes. */
  subclassesOf(ancestor: string): ClassInfo[] {
    const wanted = key(ancestor);
    return this.allClasses().filter((info) =>
      this.chainFrom(info).some((parent) => key(parent.parent ?? '') === wanted),
    );
  }

  /**
   * Lowercase fully qualified names of a class and all its parents, including a last parent
   * outside the project (e.g. `ci_controller`).
   */
  lineage(className: string): string[] {
    const parents = this.chainsOf(className)
      .flat()
      .map((info) => key(info.parent ?? ''));
    return [...new Set([key(className), ...parents].filter((name) => name !== ''))];
  }

  /**
   * Properties of a class and its parents. A child class wins over its parent; classes that
   * share the name merge their types.
   */
  allProperties(className: string): Map<string, PhpType> {
    const properties = new Map<string, PhpType>();
    for (const chain of this.chainsOf(className)) {
      const ofChain = new Map<string, PhpType>();
      for (const info of [...chain].reverse()) {
        for (const [name, type] of info.properties) {
          ofChain.set(name, type);
        }
      }
      for (const [name, type] of ofChain) {
        const known = properties.get(name);
        properties.set(name, known === undefined ? type : unionTypes(known, type));
      }
    }
    return properties;
  }

  private allClasses(): ClassInfo[] {
    return [...this.classes.values()].flat();
  }

  /** One chain per class of that name: the class, then its known parents. */
  private chainsOf(className: string): ClassInfo[][] {
    return (this.classes.get(key(className)) ?? []).map((info) => this.chainFrom(info));
  }

  private chainFrom(start: ClassInfo): ClassInfo[] {
    const chain: ClassInfo[] = [];
    let current: ClassInfo | undefined = start;
    while (current !== undefined && chain.length < MAX_PARENTS && !chain.includes(current)) {
      chain.push(current);
      current = current.parent === null ? undefined : this.find(current.parent);
    }
    return chain;
  }
}

/** Asks each chain, and merges the answers of the chains that have one. */
function mergeChains(
  chains: ClassInfo[][],
  lookup: (chain: ClassInfo[]) => PhpType | undefined,
): PhpType | undefined {
  const types = chains.map(lookup).filter((type): type is PhpType => type !== undefined);
  return types.length === 0 ? undefined : unionTypes(...types);
}

/** Return type of the built-in methods of a CodeIgniter 4 model. */
function modelMethodType(chain: ClassInfo[], method: string, base: string): PhpType | undefined {
  const first = chain[0];
  if (first === undefined) {
    return undefined;
  }
  if (MODEL_CHAIN_METHODS.has(method)) {
    return phpType(classTypeName(first.name));
  }

  const row =
    chain.find((info) => info.modelReturnType !== null)?.modelReturnType ??
    phpType(CODEIGNITER_4_MODEL_BASES[base] ?? 'array');
  switch (method) {
    case 'find':
    case 'first':
      return unionTypes(row, phpType('null'));
    case 'findall':
      return arrayOf(row);
    default:
      return undefined;
  }
}

function key(name: string): string {
  return name.replace(/^\\/, '').toLowerCase();
}

function shortName(name: string): string {
  return (name.split('\\').at(-1) ?? name).toLowerCase();
}
