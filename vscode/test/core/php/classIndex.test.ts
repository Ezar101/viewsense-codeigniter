import { describe, expect, it } from 'vitest';
import { buildClassIndex } from '../../../src/core/php/indexClasses';
import { formatType, MIXED } from '../../../src/core/types/phpType';
import type { ViewCallRule } from '../../../src/core/project/config';
import { analyzeViewFile } from '../../../src/core/views/findViewCalls';

/**
 * Builds the index from several snippets (one per file), then gives the type of each variable
 * passed to the views of the last snippet.
 */
function viewTypes(...files: string[]): Record<string, string> {
  return typesOfLastFile(files, []);
}

/** Same as `viewTypes()`, with a `render()` project method as in a `.viewsense.json` file. */
function viewTypesWithRender(...files: string[]): Record<string, string> {
  return typesOfLastFile(files, [
    { kind: 'method', name: 'render', viewArgument: 0, dataArgument: 1, layout: null },
  ]);
}

function typesOfLastFile(files: string[], viewCalls: ViewCallRule[]): Record<string, string> {
  const sources = files.map((code, index) => ({
    code: `<?php\n${code}`,
    path: `${String(index)}.php`,
  }));
  const classes = buildClassIndex(sources);
  const last = sources.at(-1);
  if (last === undefined) {
    return {};
  }

  const variables = analyzeViewFile(last.code, last.path, { classes, viewCalls }).calls.flatMap(
    (call) => call.variables,
  );
  return Object.fromEntries(variables.map(({ name, type }) => [name, formatType(type)]));
}

const PRODUCT_MODEL = `
  /**
   * @method Product[] get_latest(int $limit)
   */
  class Product_model extends CI_Model {
    /** @return Product[] */
    public function get_all(): array { return []; }
    public function find(int $id): ?Product { return null; }
    public function count() { return 0; }
  }
`;

describe('properties and methods', () => {
  it('reads @property on the class and its parents', () => {
    const base = '/** @property Cart $cart */ class MY_Controller extends CI_Controller {}';
    const controller = `
      /** @property Product_model $products */
      class Products extends MY_Controller {
        public function index() {
          view('list', ['products' => $this->products, 'cart' => $this->cart]);
        }
      }
    `;
    expect(viewTypes(base, controller)).toEqual({ products: '\\Product_model', cart: '\\Cart' });
  });

  it('reads typed properties, @var properties and $this assignments', () => {
    const controller = `
      namespace App\\Controllers;
      use App\\Models\\ProductModel;
      use App\\Libraries\\Cart;
      class Shop {
        private ProductModel $products;
        /** @var Cart */
        protected $cart;
        private $session;
        private ?string $title = null;
        public function __construct() { $this->session = new \\App\\Libraries\\Session(); }
        public function index() {
          return view('shop', [
            'products' => $this->products,
            'cart' => $this->cart,
            'session' => $this->session,
            'title' => $this->title,
            'unknown' => $this->missing,
          ]);
        }
      }
    `;
    expect(viewTypes(controller)).toEqual({
      products: '\\App\\Models\\ProductModel',
      cart: '\\App\\Libraries\\Cart',
      session: '\\App\\Libraries\\Session',
      title: 'string|null',
      unknown: 'mixed',
    });
  });

  it('reads @return, native return types and @method', () => {
    const controller = `
      /** @property Product_model $products */
      class Products {
        public function index() {
          view('list', [
            'all' => $this->products->get_all(),
            'one' => $this->products->find(1),
            'latest' => $this->products->get_latest(3),
            'count' => $this->products->count(),
            'missing' => $this->products->nothing(),
          ]);
        }
      }
    `;
    expect(viewTypes(PRODUCT_MODEL, controller)).toEqual({
      all: '\\Product[]',
      one: '\\Product|null',
      latest: '\\Product[]',
      count: 'mixed',
      missing: 'mixed',
    });
  });

  it('follows method calls on local variables and chains', () => {
    const code = `
      class Category { public function name(): string { return ''; } }
      class Product { public ?Category $category = null; public function category(): Category { return new Category(); } }
      function show(Product $product) {
        view('show', [
          'category' => $product->category,
          'name' => $product->category()->name(),
          'nullsafe' => $product->category?->name(),
        ]);
      }
    `;
    expect(viewTypes(code)).toEqual({
      category: '\\Category|null',
      name: 'string',
      nullsafe: 'string|null',
    });
  });

  it('reads static calls and parent::', () => {
    const code = `
      class Base { public static function make(): static { return new static(); } }
      class Product extends Base {
        public static function featured(): self { return new self(); }
        public function index() {
          view('show', ['made' => Product::make(), 'featured' => self::featured(), 'parent' => parent::make()]);
        }
      }
    `;
    // `static` is the class the method is called on, and parent:: forwards the calling class.
    expect(viewTypes(code)).toEqual({
      made: '\\Product',
      featured: '\\Product',
      parent: '\\Product',
    });
  });

  it('ignores method calls on scalar types', () => {
    expect(viewTypes("$name = 'Ada'; view('home', ['x' => $name->length()]);")).toEqual({
      x: 'mixed',
    });
  });
});

describe('CodeIgniter 3 loader', () => {
  it('knows what $this->load->model() and ->library() load', () => {
    const controller = `
      class Shop extends CI_Controller {
        public function __construct() {
          parent::__construct();
          $this->load->model('product_model');
          $this->load->model('admin/User_model', 'users');
          $this->load->model(['order_model', 'category_model' => 'categories']);
          $this->load->library('cart');
          $this->load->library('email', [], 'mailer');
          $this->load->database();
        }
        public function index() {
          view('shop', [
            'products' => $this->product_model,
            'users' => $this->users,
            'orders' => $this->order_model,
            'categories' => $this->categories,
            'cart' => $this->cart,
            'mailer' => $this->mailer,
            'db' => $this->db,
          ]);
        }
      }
    `;
    expect(viewTypes(controller)).toEqual({
      products: '\\Product_model',
      users: '\\User_model',
      orders: '\\Order_model',
      categories: '\\Category_model',
      cart: '\\CI_Cart',
      mailer: '\\CI_Email',
      db: '\\CI_DB_query_builder',
    });
  });

  it('reads models, libraries and drivers from config/autoload.php', () => {
    const autoload = `<?php
      $autoload['libraries'] = array('database', 'session', 'form_validation', 'notifier', 'user_agent' => 'ua');
      $autoload['drivers'] = array('cache');
      $autoload['helper'] = ['url'];
      $autoload['model'] = ['SiteConfiguration_model' => 'siteconfig', 'product_model'];
    `;
    const classes = buildClassIndex([
      { path: 'application/config/autoload.php', code: autoload },
      { path: 'application/libraries/Notifier.php', code: '<?php class Notifier {}' },
      { path: 'application/libraries/MY_Session.php', code: '<?php class MY_Session {}' },
    ]);
    const types = Object.fromEntries(
      [...classes.loadedProperties].map(([name, type]) => [name, formatType(type)]),
    );

    expect(types).toEqual({
      db: '\\CI_DB_query_builder',
      session: '\\MY_Session',
      form_validation: '\\CI_Form_validation',
      notifier: '\\Notifier',
      ua: '\\CI_User_agent',
      cache: '\\CI_Cache',
      siteconfig: '\\SiteConfiguration_model',
      product_model: '\\Product_model',
    });
  });

  it('finds library extensions with the subclass_prefix of config/config.php', () => {
    const classes = buildClassIndex([
      { path: 'application/config/config.php', code: "<?php $config['subclass_prefix'] = 'App_';" },
      {
        path: 'application/config/autoload.php',
        code: "<?php $autoload['libraries'] = ['session', 'email'];",
      },
      { path: 'application/libraries/App_Session.php', code: '<?php class App_Session {}' },
      // With a custom prefix, CodeIgniter ignores MY_ classes.
      { path: 'application/libraries/MY_Email.php', code: '<?php class MY_Email {}' },
    ]);
    expect(formatType(classes.instanceProperty('session') ?? MIXED)).toBe('\\App_Session');
    expect(formatType(classes.instanceProperty('email') ?? MIXED)).toBe('\\CI_Email');
  });

  it('ignores $autoload outside config/autoload.php', () => {
    const classes = buildClassIndex([
      {
        path: 'application/controllers/Shop.php',
        code: "<?php $autoload['model'] = ['order_model'];",
      },
    ]);
    expect(classes.loadedProperties.size).toBe(0);
  });

  it('gives the property name CodeIgniter uses for user_agent and unit_test', () => {
    const controller =
      "class Shop { function index() { $this->load->library(['user_agent', 'unit_test']); } }";
    const classes = buildClassIndex([
      { path: 'application/controllers/Shop.php', code: `<?php ${controller}` },
    ]);
    expect([...classes.loadedProperties.keys()].sort()).toEqual(['agent', 'unit']);
  });

  it('shares loaded models with other files and with views', () => {
    const base =
      "class MY_Controller { public function __construct() { $this->load->model('product_model'); } }";
    const view = "$this->load->view('partial', ['latest' => $this->product_model->get_latest(1)]);";
    expect(viewTypes(PRODUCT_MODEL, base, view)).toEqual({ latest: '\\Product[]' });
  });
});

describe('function calls', () => {
  it('knows common PHP functions and CodeIgniter helpers', () => {
    const view = `
      view('order', [
        'pageTitle' => sprintf('Order #%s', $number),
        'total' => number_format($amount, 2),
        'count' => count($items),
        'json' => json_encode($items),
        'tags' => explode(',', $list),
        'qualified' => \\strtoupper($name),
        'url' => site_url('orders'),
        'ci' => get_instance(),
        'unknown' => some_function(),
        'sameAsInput' => str_replace('a', 'b', $text),
      ]);
    `;
    expect(viewTypes(view)).toEqual({
      pageTitle: 'string',
      total: 'string',
      count: 'int',
      json: 'false|string',
      tags: 'array',
      qualified: 'string',
      url: 'string',
      ci: '\\CI_Controller',
      unknown: 'mixed',
      sameAsInput: 'mixed',
    });
  });

  it("reads the project's own helpers, which win over the known functions", () => {
    const helpers = `
      /** @return Product[] */
      function featured_products() { return []; }
      function format_price(float $price): string { return ''; }
      function maybe_order(): ?Order { return null; }
      // A MY_ helper that replaces a CodeIgniter one.
      function site_url($uri = ''): array { return []; }
      function no_type() { return 1; }
    `;
    const view = `
      view('home', [
        'featured' => featured_products(),
        'price' => format_price(9.5),
        'order' => maybe_order(),
        'url' => site_url(),
        'untyped' => no_type(),
      ]);
    `;
    expect(viewTypes(helpers, view)).toEqual({
      featured: '\\Product[]',
      price: 'string',
      order: '\\Order|null',
      url: 'array',
      untyped: 'mixed',
    });
  });

  it('reads helpers declared in a namespace', () => {
    const helpers =
      'namespace App\\Helpers; use App\\Entities\\Product; function first_product(): Product {}';
    expect(viewTypes(helpers, "view('home', ['p' => first_product()]);")).toEqual({
      p: '\\App\\Entities\\Product',
    });
  });
});

describe('CodeIgniter 4 projects with Shield', () => {
  const MODELS = `
    namespace App\\Models;
    use App\\Entities\\User;
    use CodeIgniter\\Shield\\Models\\UserModel as ShieldUserModel;
    class UserModel extends ShieldUserModel {
      protected $returnType = User::class;
      /** @return User[] */
      public function getOrganizationMembers(int $orgId): array { return []; }
    }
    class PostModel extends \\CodeIgniter\\Model {}
    class GroupModel extends \\CodeIgniter\\Shield\\Models\\GroupModel {}
  `;

  it('reads a model typed with an inline @var comment', () => {
    const controller = `
      namespace App\\Controllers;
      use App\\Models\\UserModel;
      class Directory {
        public function show() {
          /** @var UserModel $userModel */
          $userModel = model(setting('Auth.userProvider'));
          $untyped = model(setting('Auth.userProvider'));
          return $this->render('directory/show', [
            'members' => $userModel->getOrganizationMembers(1),
            'participants' => $userModel->select('users.*')->join('cp', 'x')->where('a', 1)->findAll(),
            'untyped' => $untyped,
          ]);
        }
      }
    `;
    expect(viewTypesWithRender(MODELS, controller)).toEqual({
      members: '\\App\\Entities\\User[]',
      participants: '\\App\\Entities\\User[]',
      untyped: 'mixed',
    });
  });

  it('types the pager of a model, and Shield models without $returnType', () => {
    const controller = `
      use App\\Models\\PostModel;
      use App\\Models\\GroupModel;
      $model = model(PostModel::class);
      view('posts', ['pager' => $model->pager, 'groups' => (new GroupModel())->findAll()]);
    `;
    expect(viewTypes(MODELS, controller)).toEqual({
      pager: '\\CodeIgniter\\Pager\\Pager',
      groups: 'array[]',
    });
  });

  it('reads promoted constructor properties', () => {
    const event = `
      namespace App\\Events;
      use App\\Entities\\Organization;
      use App\\Entities\\User;
      final readonly class NewMemberAdded {
        public function __construct(public User $user, public Organization $organization, public string $tempPassword, int $notAProperty) {}
      }
    `;
    const listener = `
      use App\\Events\\NewMemberAdded;
      function handle(NewMemberAdded $event) {
        view('emails/member_added', [
          'user' => $event->user,
          'tempPassword' => $event->tempPassword,
          'none' => $event->notAProperty,
        ]);
      }
    `;
    expect(viewTypes(event, listener)).toEqual({
      user: '\\App\\Entities\\User',
      tempPassword: 'string',
      none: 'mixed',
    });
  });
});

describe('constants', () => {
  it('reads define(), const and class constants, also from a parent class', () => {
    const constants = `
      defined('ORDER_STATE') OR define('ORDER_STATE', ['pending' => 'En attente', 'paid' => 'Payee']);
      const MAX_ITEMS = 50;
      class Admin_Controller {
        protected const ITEMS_PER_PAGE = 20;
      }
      class Setting extends Admin_Controller {
        private const CONTACT_FIELDS = ['email' => 'E-mail', 'phone' => 'Phone'];
        public const string LABEL = 'Settings';
        public function index() {
          $this->load->view('setting', [
            'status' => ORDER_STATE,
            'label' => ORDER_STATE['pending'],
            'max' => MAX_ITEMS,
            'perPage' => self::ITEMS_PER_PAGE,
            'parentPerPage' => parent::ITEMS_PER_PAGE,
            'fields' => self::CONTACT_FIELDS,
            'title' => Setting::LABEL,
            'unknown' => UNDEFINED_CONSTANT,
          ]);
        }
      }
    `;
    expect(viewTypes(constants)).toEqual({
      status: 'string[]',
      label: 'string',
      max: 'int',
      perPage: 'int',
      parentPerPage: 'int',
      fields: 'string[]',
      title: 'string',
      unknown: 'mixed',
    });
  });
});

describe('late static binding', () => {
  it('gives the called model for a base model method that returns static', () => {
    const models = `
      class MY_Model extends CI_Model {
        public function findOneBy(array $criteria): ?static { return null; }
        /** @return static[] */
        public function findBy(array $criteria): array { return []; }
      }
      class Service_model extends MY_Model {
        public ?string $description = null;
        public function getImage(): string { return ''; }
      }
    `;
    const controller = `
      class Service extends CI_Controller {
        public function show() {
          $this->load->model('Service_model', 'service');
          $service = $this->service->findOneBy(['slug' => 'a']);
          $this->load->view('Service/show', [
            'service' => $service,
            'services' => $this->service->findBy([]),
            'pageDescription' => $service->description ?? '',
            'pageImage' => $service->getImage(),
          ]);
        }
      }
    `;
    expect(viewTypes(models, controller)).toEqual({
      service: '\\Service_model|null',
      services: '\\Service_model[]',
      pageDescription: 'string',
      pageImage: 'string',
    });
  });
});

describe('arrays in the code', () => {
  it('keeps both types when two variables are swapped', () => {
    const code = `
      function index(?string $from, int $page) {
        $to = 'now';
        [$from, $to] = [$to, $from];
        view('list', ['from' => $from, 'to' => $to]);
      }
    `;
    expect(viewTypes(code)).toEqual({ from: 'string', to: 'string|null' });
  });

  it('prefers a typed list over an empty array, and types foreach keys and items', () => {
    const code = `
      /** @return Product[] */
      function products(): array { return []; }
      $list = rand() ? products() : [];
      foreach ($list as $key => $product) {
        view('box', ['key' => $key, 'product' => $product, 'list' => $list]);
      }
      foreach ($unknown as $other => $item) { view('other', ['other' => $other]); }
    `;
    expect(viewTypes(code)).toEqual({
      key: 'int|string',
      product: '\\Product',
      list: '\\Product[]',
      other: 'mixed',
    });
  });
});

describe('classes that share a name', () => {
  it('follows the parents of each controller of the same name', () => {
    const bases = `
      class Admin_Controller extends CI_Controller {
        /** @return array{0: string, 1: int} */
        protected function paginate(string $uri): array { return ['', 0]; }
      }
      class Customer_Controller extends CI_Controller {
        protected int $userId;
      }
    `;
    // controllers/admin/Review.php, then controllers/customer/Review.php
    const adminReview = `
      class Review extends Admin_Controller {
        public function index() {
          [$pagination, $offset] = $this->paginate('reviews');
          $this->load->view('Admin/Review/index', ['pagination' => $pagination, 'offset' => $offset]);
        }
      }
    `;
    const customerReview = 'class Review extends Customer_Controller {}';

    expect(viewTypes(bases, customerReview, adminReview)).toEqual({
      pagination: 'string',
      offset: 'int',
    });
  });
});

describe('array shapes', () => {
  const PAGINATOR = `
    class Paginator {
      /** @return array{0: string, 1: int} */
      public function get_pagination(string $url, int $total): array { return ['', 0]; }
      /** @return array{links: string, offset: int, pages: Product[]} */
      public function details(): array { return []; }
    }
  `;

  it('types the variables of a destructuring', () => {
    const controller = `
      /** @property Paginator $paginator */
      class Orders {
        public function index() {
          [$pagination, $offset] = $this->paginator->get_pagination('/orders', 10);
          list(, $second) = $this->paginator->get_pagination('/orders', 10);
          ['links' => $links, 'pages' => $pages] = $this->paginator->details();
          [$a, $b, $extra] = $this->paginator->get_pagination('/orders', 10);
          view('orders', [
            'pagination' => $pagination,
            'offset' => $offset,
            'second' => $second,
            'links' => $links,
            'pages' => $pages,
            'extra' => $extra,
          ]);
        }
      }
    `;
    expect(viewTypes(PAGINATOR, controller)).toEqual({
      pagination: 'string',
      offset: 'int',
      second: 'int',
      links: 'string',
      pages: '\\Product[]',
      extra: 'mixed',
    });
  });

  it('types an element read with a literal key, and any element of a list', () => {
    const controller = `
      /** @property Paginator $paginator */
      class Orders {
        public function index(array $ids) {
          $result = $this->paginator->get_pagination('/orders', 10);
          $details = $this->paginator->details();
          view('orders', [
            'first' => $result[0],
            'offset' => $result[1],
            'links' => $details['links'],
            'page' => $details['pages'][$ids[0]],
            'whole' => $result,
          ]);
        }
      }
    `;
    expect(viewTypes(PAGINATOR, controller)).toEqual({
      first: 'string',
      offset: 'int',
      links: 'string',
      page: '\\Product',
      whole: 'array{0: string, 1: int}',
    });
  });

  it('gives the item type of a shape in a foreach', () => {
    const code = `
      /** @return array{0: string, 1: int} */
      function pair(): array { return ['', 0]; }
      foreach (pair() as $value) { view('item', ['value' => $value]); }
    `;
    expect(viewTypes(code)).toEqual({ value: 'int|string' });
  });
});

describe('CodeIgniter 4 models', () => {
  const ENTITY_MODEL = `
    namespace App\\Models;
    use App\\Entities\\Product;
    use CodeIgniter\\Model;
    class ProductModel extends Model {
      protected $returnType = Product::class;
      public function featured(): array { return []; }
    }
  `;

  it('types find(), first(), findAll() and chained queries from $returnType', () => {
    const controller = `
      namespace App\\Controllers;
      use App\\Models\\ProductModel;
      class Products {
        public function index() {
          $model = model(ProductModel::class);
          return view('list', [
            'one' => $model->find(1),
            'first' => $model->where('active', 1)->first(),
            'all' => $model->orderBy('name')->limit(10)->findAll(),
            'own' => $model->featured(),
            'byName' => model('ProductModel'),
            'byFullName' => model('App\\Models\\ProductModel'),
          ]);
        }
      }
    `;
    expect(viewTypes(ENTITY_MODEL, controller)).toEqual({
      one: '\\App\\Entities\\Product|null',
      first: '\\App\\Entities\\Product|null',
      all: '\\App\\Entities\\Product[]',
      own: 'array',
      byName: '\\App\\Models\\ProductModel',
      byFullName: '\\App\\Models\\ProductModel',
    });
  });

  it("uses CodeIgniter's 'array' default and inherited $returnType", () => {
    const models = `
      namespace App\\Models;
      class BaseModel extends \\CodeIgniter\\Model { protected $returnType = 'object'; }
      class UserModel extends BaseModel {}
      class TagModel extends \\CodeIgniter\\Model {}
    `;
    const controller = `
      use App\\Models\\UserModel;
      use App\\Models\\TagModel;
      view('list', ['users' => (new UserModel())->findAll(), 'tags' => (new TagModel())->findAll()]);
    `;
    expect(viewTypes(models, controller)).toEqual({ users: 'object[]', tags: 'array[]' });
  });

  it('leaves model() unknown when two classes have the same short name', () => {
    const models = 'namespace A; class UserModel {} namespace B; class UserModel {}';
    expect(viewTypes(models, "view('x', ['m' => model('UserModel')]);")).toEqual({ m: 'mixed' });
  });
});
