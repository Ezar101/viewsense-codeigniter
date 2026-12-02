# Changelog

All notable changes to the VS Code extension are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.3] - 2026-12-02

### Changed

- `$this` is typed in every view that has a block, not only in views that already use it, so
  `$this->` completes as soon as you start typing it. This matters most in CodeIgniter 3
  projects, where views often never use `$this`.

### Added

- CodeIgniter 3: models, libraries and drivers listed in `config/autoload.php` are known, like
  those loaded with `$this->load->model()` and `$this->load->library()`. A `database` library
  gives `$this->db`.

### Fixed

- CodeIgniter 3: framework libraries have their real class. `$this->session` is
  `\CI_Session` and `$this->form_validation` is `\CI_Form_validation`, or your `MY_Session`
  extension when the project has one. A custom `$config['subclass_prefix']` in
  `config/config.php` is read too. `user_agent` and `unit_test` are reached as `$this->agent`
  and `$this->unit`, as in CodeIgniter.

## [0.1.2] - 2026-12-02

Better types, after testing on real CodeIgniter 3 and 4 projects.

### Fixed

- Function calls no longer give `mixed`: `'title' => sprintf(...)` now gives `string`. ViewSense
  knows the return type of common PHP functions and CodeIgniter helpers (`sprintf`,
  `number_format`, `count`, `site_url`, `form_open`...), and reads the native return type or
  `@return` of your own helper functions.
- Partial views no longer list every variable of every view that includes them: they keep the
  variables passed to them, and only the inherited ones they use. A partial shared by many
  views went from dozens of `@var` lines to a few.
- Array shapes such as `@return array{0: string, 1: int}` keep the type of each element:
  `[$links, $offset] = $paginator->get_pagination(...)` now gives `string` and `int`, and so do
  `$result[0]` and `$row['name']`.
- Two classes with the same name, such as `controllers/admin/Review.php` and
  `controllers/customer/Review.php` in CodeIgniter 3, no longer hide each other: each one keeps
  the methods of its own parent.
- Constants have a type: `define('ORDER_STATE', [...])`, `const MAX = 50;` and class constants
  such as `self::ITEMS_PER_PAGE`, also from a parent class.
- `static` as a return type gives the class the method is called on: `findOneBy(): ?static`
  declared in `MY_Model` gives `Service_model|null` on `$this->service->findOneBy()`.
- An array written in the code with values of one type is a typed list: `['a' => 'x']` gives
  `string[]`. `Product[]|array` (a list, or an empty `[]`) becomes `Product[]`, and the key of a
  `foreach` over an array is `int|string`.
- Swapping variables (`[$from, $to] = [$to, $from]`) keeps their types.
- `array_sum()` and `array_product()` give `float|int`.
- A `/** @var UserModel $userModel */` comment types the variable of the next line, for values
  the code can't describe, such as `model(setting('Auth.userProvider'))`. ViewSense's own block
  never overrides the analysis.
- Promoted constructor properties (`__construct(public User $user)`) are read like other
  properties.
- CodeIgniter 4: Shield models are models too (`find()`, `findAll()`, `where()`...), and every
  model has a `pager` property of type `\CodeIgniter\Pager\Pager`.

## [0.1.1] - 2026-11-24

### Fixed

- CodeIgniter 4: no more "Expected type 'string|Stringable|null'. Found 'void'" warning on
  `<?= $this->extend() ?>`, `<?= $this->section() ?>` and `<?= $this->endSection() ?>`, the way
  the CodeIgniter docs write them. `$this` is now `ViewSense_CI4_View`, a class generated in
  `.viewsense/ci4_view.php`.
- Class names in the blocks start with a backslash (`\Product`), so PHP Namespace Resolver no
  longer reports them as "not imported".

## [0.1.0] - 2026-11-23

First preview release.

### Added

- "ViewSense: Update View Hints" command for CodeIgniter 3 and 4 projects: writes a
  `/** @var */` block with the variables each view receives, and their types.
- Types from literals, `new`, parameters, local variables, typed properties, `@property`, `@var`,
  `@return`, `@method`, loaded models and libraries (CodeIgniter 3), `model()` and model
  `$returnType` (CodeIgniter 4).
- `$this` in views.
- `$this->load->vars()`, the CodeIgniter 4 renderer, and partial views.
- `.viewsense.json` for your own render methods and helpers.
- Update on save (`viewsense.updateOnSave`) and warnings on out-of-date blocks.

[Unreleased]: https://github.com/Ezar101/viewsense-codeigniter/compare/vscode-v0.1.3...HEAD
[0.1.3]: https://github.com/Ezar101/viewsense-codeigniter/compare/vscode-v0.1.2...vscode-v0.1.3
[0.1.2]: https://github.com/Ezar101/viewsense-codeigniter/compare/vscode-v0.1.1...vscode-v0.1.2
[0.1.1]: https://github.com/Ezar101/viewsense-codeigniter/compare/vscode-v0.1.0...vscode-v0.1.1
[0.1.0]: https://github.com/Ezar101/viewsense-codeigniter/releases/tag/vscode-v0.1.0
