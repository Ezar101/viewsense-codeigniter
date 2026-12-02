import { describe, expect, it } from 'vitest';
import {
  analyzeProject,
  viewFilePath,
  type ProjectAnalysis,
} from '../../../src/core/project/analyzeProject';
import { loadConfig } from '../../../src/core/project/config';
import { detectProject } from '../../../src/core/project/detectProject';
import { nodeProjectFiles, type ProjectFiles } from '../../../src/core/project/projectFiles';
import { formatType } from '../../../src/core/types/phpType';
import { fixturePath } from '../../fixtures';

/** In-memory project, for cases the fixtures don't cover. */
function memoryFiles(files: Record<string, string>): ProjectFiles {
  const paths = Object.keys(files).sort();
  return {
    exists: (path) =>
      Promise.resolve(path in files || paths.some((file) => file.startsWith(`${path}/`))),
    read: (path) => Promise.resolve(files[path] ?? null),
    listPhpFiles: (folder) =>
      Promise.resolve(
        paths.filter((path) => path.startsWith(`${folder}/`) && path.endsWith('.php')),
      ),
  };
}

/** Analyzes a project the way the extension does: `.viewsense.json` first, then detection. */
async function analyze(files: ProjectFiles): Promise<ProjectAnalysis> {
  const { config } = await loadConfig(files);
  const project = await detectProject(files, config);
  if (project === null) {
    throw new Error('No project detected');
  }
  return analyzeProject(project, files);
}

async function analyzeFixture(name: string): Promise<Record<string, Record<string, string>>> {
  const { views } = await analyze(nodeProjectFiles(fixturePath(name)));
  return Object.fromEntries(
    [...views].map(([path, variables]) => [
      path,
      Object.fromEntries([...variables].map(([name, type]) => [name, formatType(type)])),
    ]),
  );
}

async function generatedFiles(name: string): Promise<ReadonlyMap<string, string>> {
  return (await analyze(nodeProjectFiles(fixturePath(name)))).generatedFiles;
}

describe('detectProject', () => {
  it('detects the CodeIgniter 3 fixture', async () => {
    expect(await detectProject(nodeProjectFiles(fixturePath('ci3')))).toEqual({
      version: 3,
      appFolder: 'application',
      viewsFolder: 'application/views',
      viewCalls: [],
    });
  });

  it('detects the CodeIgniter 4 fixture', async () => {
    expect(await detectProject(nodeProjectFiles(fixturePath('ci4')))).toEqual({
      version: 4,
      appFolder: 'app',
      viewsFolder: 'app/Views',
      viewCalls: [],
    });
  });

  it('uses the folders and the version of .viewsense.json', async () => {
    const files = memoryFiles({ 'src/config/config.php': '<?php' });
    expect(await detectProject(files, { appFolder: 'src', viewCalls: [] })).toEqual({
      version: 3,
      appFolder: 'src',
      viewsFolder: 'src/views',
      viewCalls: [],
    });
    expect(
      await detectProject(memoryFiles({}), {
        version: 4,
        viewsFolder: 'themes/default',
        viewCalls: [],
      }),
    ).toMatchObject({ version: 4, appFolder: 'app', viewsFolder: 'themes/default' });
  });

  it('detects CodeIgniter 4 from composer.json alone', async () => {
    const files = memoryFiles({
      'composer.json': '{"require": {"codeigniter4/framework": "^4.6"}}',
    });
    expect((await detectProject(files))?.version).toBe(4);
  });

  it('detects CodeIgniter 3 from the system folder alone', async () => {
    const files = memoryFiles({ 'system/core/CodeIgniter.php': '<?php' });
    expect((await detectProject(files))?.version).toBe(3);
  });

  it('returns null for another kind of project', async () => {
    expect(
      await detectProject(memoryFiles({ 'composer.json': '{"name": "acme/blog"}' })),
    ).toBeNull();
  });
});

describe('analyzeProject', () => {
  it('gives the variables of each CodeIgniter 3 view file, merged across controllers', async () => {
    // `site_name` comes from `$this->load->vars()` in MY_Controller. Every view with a block also
    // gets `$this`, even when it doesn't use it yet.
    const ci3This = { this: '\\ViewSense_CI3_View' };
    const listVariables = {
      site_name: 'string',
      title: 'string|null',
      products: '\\Product[]',
      page: 'int|string',
    };
    expect(await analyzeFixture('ci3')).toEqual({
      'application/views/products/list.php': { ...ci3This, ...listVariables },
      'application/views/products/show.php': {
        ...ci3This,
        site_name: 'string',
        product: '\\Product|null',
        in_cart: 'bool',
      },
      // From `$this->render()`, declared in .viewsense.json.
      'application/views/products/form.php': {
        ...ci3This,
        site_name: 'string',
        title: 'string',
        errors: 'array',
        product: '\\Product',
      },
      // The render() rule names this layout: it gets the same data as products/form.
      'application/views/layouts/main.php': {
        ...ci3This,
        site_name: 'string',
        content: 'mixed',
        title: 'string',
        errors: 'array',
        product: '\\Product',
      },
      // `$product` from the foreach of products/list. The partial uses none of the variables it
      // inherits from products/list, so it doesn't list them.
      'application/views/partials/product_card.php': { ...ci3This, product: '\\Product' },
      // From `include_view()`, declared in .viewsense.json.
      'application/views/partials/pagination.php': { ...ci3This, page: 'int|string' },
    });
  });

  it('gives the variables of each CodeIgniter 4 view file', async () => {
    const ci4This = { this: '\\ViewSense_CI4_View' };
    expect(await analyzeFixture('ci4')).toEqual({
      'app/Views/products/index.php': {
        ...ci4This,
        title: 'string',
        products: '\\App\\Entities\\Product[]',
      },
      'app/Views/products/show.php': { ...ci4This, product: '\\App\\Entities\\Product|null' },
      'app/Views/products/form.php': {
        ...ci4This,
        title: 'string',
        product: '\\App\\Entities\\Product',
        errors: 'array',
      },
      // No variable, but the layout uses `$this->renderSection()`.
      'app/Views/layouts/main.php': ci4This,
      // From products/index (view() in a foreach) and products/show ($this->include()).
      'app/Views/partials/product_card.php': {
        ...ci4This,
        product: '\\App\\Entities\\Product|null',
      },
    });
  });

  it('shares load->vars() only with views of the class and its children', async () => {
    const files = memoryFiles({
      'application/config/config.php': '<?php',
      'application/core/Admin_Controller.php':
        "<?php class Admin_Controller extends CI_Controller { public function __construct() { $this->load->vars('admin', true); } }",
      'application/controllers/Users.php':
        "<?php class Users extends Admin_Controller { public function index() { $this->load->view('users', ['admin' => 'yes']); } }",
      'application/controllers/Home.php':
        "<?php class Home extends CI_Controller { public function index() { $this->load->view('home'); } }",
      'application/views/users.php': '<p>Users</p>',
      'application/views/home.php': '<p>Home</p>',
    });
    const project = await detectProject(files);
    if (project === null) {
      throw new Error('No project detected');
    }

    const { views } = await analyzeProject(project, files);
    // What the call passes itself wins over the shared value.
    expect(formatType(views.get('application/views/users.php')?.get('admin') ?? [])).toBe('string');
    expect(views.get('application/views/home.php')?.has('admin')).toBe(false);
  });

  it('stops on views that include each other', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Controllers/Home.php': "<?php view('a', ['n' => 1]);",
      'app/Views/a.php': "<?= view('b', ['fromA' => 'x']) ?>",
      'app/Views/b.php': "<?= view('a', ['fromB' => 2.5]) ?>",
    });
    const project = await detectProject(files);
    if (project === null) {
      throw new Error('No project detected');
    }

    const { views } = await analyzeProject(project, files);
    // `fromA` comes back to a.php through b.php, but a.php never uses it.
    expect([...(views.get('app/Views/a.php')?.keys() ?? [])].sort()).toEqual([
      'fromB',
      'n',
      'this',
    ]);
  });

  it('keeps the inherited variables a partial uses, through nested partials', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Controllers/Shop.php':
        "<?php view('shop', ['title' => 'Shop', 'count' => 3, 'user' => new \\App\\User()]);",
      'app/Views/shop.php': "<?= view('partials/header', ['active' => 'shop']) ?>",
      // Uses $title (inherited) and $active (passed), not $count; includes another partial.
      'app/Views/partials/header.php': "<h1><?= $title ?></h1><?= view('partials/user_menu') ?>",
      // Uses $user, inherited through header.php, which itself doesn't use it.
      'app/Views/partials/user_menu.php': '<p><?= $user->name ?></p>',
    });

    const { views } = await analyze(files);
    const names = (path: string): string[] => [...(views.get(path)?.keys() ?? [])].sort();

    expect(names('app/Views/shop.php')).toEqual(['count', 'this', 'title', 'user']);
    expect(names('app/Views/partials/header.php')).toEqual(['active', 'this', 'title']);
    expect(names('app/Views/partials/user_menu.php')).toEqual(['this', 'user']);
    expect(formatType(views.get('app/Views/partials/user_menu.php')?.get('user') ?? [])).toBe(
      '\\App\\User',
    );
  });

  it('generates the class of $this for each version', async () => {
    expect([...(await generatedFiles('ci3')).keys()]).toEqual([
      '.viewsense/ci3_view.php',
      '.viewsense/.gitignore',
    ]);
    expect([...(await generatedFiles('ci4')).keys()]).toEqual([
      '.viewsense/ci4_view.php',
      '.viewsense/.gitignore',
    ]);
  });

  it('gives $this to a view with variables even when it does not use $this yet', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Controllers/Home.php': "<?php view('home', ['a' => 1]);",
      'app/Views/home.php': '<p><?= $a ?></p>',
      'app/Views/about.php': '<p>About us</p>',
    });
    const { views, generatedFiles } = await analyze(files);

    expect([...(views.get('app/Views/home.php')?.keys() ?? [])].sort()).toEqual(['a', 'this']);
    expect(views.has('app/Views/about.php')).toBe(false);
    expect([...generatedFiles.keys()]).toContain('.viewsense/ci4_view.php');
  });

  it('generates no file when no view has a block', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Views/about.php': '<p>About us</p>',
    });
    expect((await analyze(files)).generatedFiles.size).toBe(0);
  });

  it('describes the loader and what the controllers reach in the CodeIgniter 3 stub', async () => {
    const stub = (await generatedFiles('ci3')).get('.viewsense/ci3_view.php') ?? '';

    expect(stub).toContain('class ViewSense_CI3_View extends \\CI_Loader');
    expect(stub).toContain(' * @property \\CI_Input $input\n');
    expect(stub).toContain(' * @property \\Cart $cart\n');
    expect(stub).toContain(' * @property \\Product_model $products\n');
    expect(stub).toContain(' * @property \\Product_model $product_model\n');
  });

  it('does not count the $this line of its own block as a use of $this', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Views/old.php':
        '<?php /* viewsense:start - generated */\n/** @var \\CodeIgniter\\View\\View $this */\n/* viewsense:end */ ?>\n<p>Old</p>',
    });
    const project = await detectProject(files);
    if (project === null) {
      throw new Error('No project detected');
    }

    const analysis = await analyzeProject(project, files);
    expect(analysis.views.get('app/Views/old.php')?.size).toBe(0);
  });

  it('lists the views whose file is missing', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Controllers/Home.php': "<?php view('home', ['a' => 1]); view('missing');",
      'app/Views/home.php': '<h1>Home</h1>',
    });
    const project = await detectProject(files);
    if (project === null) {
      throw new Error('No project detected');
    }

    const analysis = await analyzeProject(project, files);
    expect([...analysis.views.keys()]).toEqual(['app/Views/home.php']);
    expect(analysis.missingViews).toEqual(['missing']);
  });

  it('gives an empty list to a view that has a block but no caller anymore', async () => {
    const files = memoryFiles({
      spark: '',
      'app/Views/old.php':
        '<?php /* viewsense:start - generated */\n/** @var int $a */\n/* viewsense:end */ ?>\n<p>Old</p>',
    });
    const project = await detectProject(files);
    if (project === null) {
      throw new Error('No project detected');
    }

    const analysis = await analyzeProject(project, files);
    expect(analysis.views.get('app/Views/old.php')?.size).toBe(0);
  });
});

describe('viewFilePath', () => {
  it('maps a view name to its file', () => {
    const project = {
      version: 3,
      appFolder: 'application',
      viewsFolder: 'application/views',
      viewCalls: [],
    } as const;
    expect(viewFilePath(project, 'products/list')).toBe('application/views/products/list.php');
    expect(viewFilePath(project, '/home')).toBe('application/views/home.php');
  });
});
