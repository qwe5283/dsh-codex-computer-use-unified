# Ticket P10-02 · 受控动态 `import()` 词法拦截器与 REPL 持久化适配

- **所属阶段**：P10 Wave 1（D23）
- **负责工作包**：WP-1 / WP-2（共享 REPL 评估引擎）
- **状态**：已完成（Lead 审阅通过，2026-12-01）
- **依赖**：无（与 `P10-01` 写域完全不相交，可并行开工）

## 1. 背景、前置实测事实与目标

Codex 原生两套 Skill 的初始化代码均依赖动态 `import(...)`：
- 桌面 `computer-use/SKILL.md`：
  ```js
  if (!globalThis.sky) {
    const { sky } = await import("@oai/sky");
    globalThis.sky = sky;
  }
  ```
- 外部浏览器 `control-chrome/SKILL.md`：
  ```js
  const { setupBrowserRuntime } = await import("<plugin root>/scripts/browser-client.mjs");
  const agent = await setupBrowserRuntime();
  ```

**前置实测结论（Node.js `v24.14.0`）**：
- 默认运行时不带 `--experimental-vm-modules`，`vm.Script({ importModuleDynamically })` 一旦被调用立即抛 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`，且 `vm.SyntheticModule === undefined`。
- 实测在词法层将表达式位置的 `import(...)` 重写为只读受控调用 `__cxuImport(...)`，同时在 `vm.Script` 保留 `importModuleDynamically` 硬抛错做纵深防御，**在电脑侧 hardened VM 与浏览器侧 `node:repl` 上均可零实验 flag 稳定运行**。

本任务在 `src/shared/repl-eval.mjs` 中提供安全、完备的词法级 `rewriteDynamicImports` 与只读白名单 `__cxuImport` 机制，并验证对原生 `guidance.md` 块作用域与 `globalThis.*` 跨 cell 持久化的完整兼容。

## 2. 冻结契约（供 Wave 2 `P10-03` 与 `P10-04` 消费）

1. **`src/shared/repl-eval.mjs` 新增导出**：
   - `export function rewriteDynamicImports(source, helperName = '__cxuImport')`
     - 纯函数，基于词法状态机精准扫描 JS 源码，仅将表达式位置的动态导入 `import(...)`（含可选空白/注释如 `import /*c*/ ("...")`）改写为 `${helperName}(...)`。
     - **严禁误改**：
       - 单引号/双引号字符串字面量、模板字面量静态文本段（**但模板插值 `${ ... }` 内部的 `import(...)` 必须正常重写**）；
       - 单行 `//` 与多行 `/* ... */` 注释；
       - 正则字面量 `/import\(/`（含字符类 `[...]` 内 `/`）；
       - 属性访问 `obj.import(...)`、`obj?.import(...)`、私有字段 `#import(`；
       - 类/对象方法声明 `{ import(x) {} }`、`class C { async import(x) {} }`；
       - 标识符后缀 `myImport(`、`re_import(`；
       - `import.meta`（后面不是 `(`，自然不改）。
     - **禁止规避与逃逸**：静态 `import ... from ...` 声明在脚本/REPL 表达式中本即语法错误；未经过重写的任何动态 `import()` 在 hardened VM 中仍被 `importModuleDynamically` 硬拦截。
2. **`ReplEvaluator` 构造与运行契约扩展**：
   - **非 hardened 模式（浏览器 `node:repl`）**：
     - 构造选项新增 `importResolver?: (specifier: string) => Promise<object> | object`。
     - 当提供 `importResolver` 时：
       - 在 `server.context` 上通过 `Object.defineProperty(context, '__cxuImport', { value, writable: false, enumerable: false, configurable: false })` 挂入不可覆写只读拦截函数；
       - `evaluate(code)` 依次执行 `rewriteTopLevelDeclarations(code)` → `rewriteDynamicImports(rewritten)`；
       - 若未配置 `importResolver`（兼容既有单测），保持原行为不变；若配置了 `importResolver`，`__cxuImport(specifier)` 校验 `typeof specifier === 'string'` 后委托给 `importResolver(specifier)`，任何抛错或拒绝均以标准异常透出。
   - **hardened 模式（电脑侧 VM/JSON 桥）**：
     - `hardenedSource(code)` 在包裹异步执行前先执行 `rewriteDynamicImports(code)`；
     - `vm.Script` 保留 `importModuleDynamically() { throw new Error('Dynamic import is blocked by the computer REPL policy.'); }` 作为纵深防御；
     - 在 VM 构造时允许 `facadeSource` 在隔离的 VM 领域内自行通过 `Object.defineProperty(globalThis, '__cxuImport', { value: ..., writable: false, enumerable: false, configurable: false })` 定义受控虚拟模块加载器（使用 `call(...)` 跨 JSON 边界向 Host 验证白名单并在 VM 内返回冻结对象，**严禁将 Host 原始函数、Error 或对象直接泄漏进 VM**）；
     - 核查并确保 `hardenedSource(code)` 对原生 `computer-use/docs/guidance.md` 的所有代码形态完全兼容：
       1. `if (!globalThis.sky) { const { sky } = await import("@oai/sky"); globalThis.sky = sky; }` → 下一个 cell 可直接读写 `sky` 与 `globalThis.sky`；
       2. `{ const x = ...; globalThis.apps = ...; }` 顶层块语句（含嵌套 `function`、`try/catch`、`await`）正确执行且不报 `SyntaxError`；
       3. `globalThis.state = ...;` 后同一 cell 与后续 cell 均可直接引用裸标识 `state`；
       4. 重复 cell 中顶层 `const`/`let` 重声明不引发 `already been declared`（或在 IIFE 作用域内互不冲突）。

## 3. 写域（Write Scope）

- `src/shared/repl-eval.mjs`
- `test/repl-eval-import.test.mjs`（新建）
- 本 ticket「6. 交付证据」节

**严格禁止修改**：`src/computer/**`、`src/browser/**`、`src/host/**`、`src/index.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

## 4. 详细规格与安全要求

1. **词法扫描器复用与健壮性**：
   - 复用 `src/shared/repl-eval.mjs` 现有的 trivia/字符串/模板/正则/标识符扫描工具函数，禁止用脆弱的纯正则替换（会误伤字符串/注释/对象方法）。
   - 处理模板字面量嵌套插值（例如 `` `${await import("@oai/sky")}` `` 内必须被重写，而 `` `import("@oai/sky")` `` 静态文本保持原样）。
   - 处理对象/类方法名 `import` 判定：若前一个有效 token 是 `{`、`,`、`;`、`async`、`get`、`set`、`static`、`*` 且 `import(...)` 匹配括号后紧跟 `{`，判定为方法定义而非动态导入调用，不予改写。
2. **禁止逃逸回归**：
   - hardened VM 仍强制 `codeGeneration: { strings: false, wasm: false }`；
   - 构造器逃逸测试（`({}).constructor.constructor('return process')`、`__cxuImport.constructor.constructor(...)` 等）全部被拦截，绝不能通过 `__cxuImport` 拿到 Host Realm 的 `Function` 构造器；
   - 在非 hardened（`node:repl`）模式下，禁止用户代码覆盖或删除 `globalThis.__cxuImport`（`writable: false, configurable: false`）。
3. **既有测试 100% 零回归**：
   - 所有依赖 `ReplEvaluator` 的既有测试（`test/browser-config-repl-images.test.mjs`、`test/computer-cua-repl.test.mjs`）必须不经修改直接全绿。

## 5. 验收标准与验证命令

- `test/repl-eval-import.test.mjs` 必须覆盖：
  - `rewriteDynamicImports` 矩阵：基础 `import("x")`、带空格/换行/注释 `import /* a */ ("x")`、动态表达式 `import(name)`、模板插值 `${await import("x")}`；以及全部**不误改**用例（单/双引号字符串、模板文本、单/多行注释、正则字面量、`obj.import("x")`、`obj?.import("x")`、`myImport("x")`、对象方法 `{ import(x) {} }`、`class A { async import(x) {} }`、`import.meta.url`）。
  - hardened VM 集成用例：原生 `computer-use/SKILL.md` 初始化代码跨 cell 持久化 `globalThis.sky`、原生 `guidance.md` `{ ... }` 块作用域 + `try/catch` + `globalThis.state` 跨 cell 读取、白名单放行与非白名单拒绝、Host 构造器逃逸测试全拦截。
  - `node:repl` 集成用例：原生 `control-chrome/SKILL.md` `const { setupBrowserRuntime } = await import("<abs>/scripts/browser-client.mjs"); const agent = await setupBrowserRuntime();` 跨 cell 重声明与复用、非白名单模块拒绝、`__cxuImport` 不可覆写。
- 验证命令：
  - `node --check src/shared/repl-eval.mjs`
  - `node --test test/repl-eval-import.test.mjs test/browser-config-repl-images.test.mjs test/computer-cua-repl.test.mjs`

## 6. 交付证据

> 子代理：`wp2-p10-02-repl-import`；完成时间 2026-12-01；未 `git commit`（由 lead 审阅后统一提交）。

### 6.1 实现摘要

**① `rewriteDynamicImports(source, helperName = '__cxuImport')`（新增导出，纯函数）**

- 基于 `src/shared/repl-eval.mjs` 既有词法状态机实现：复用 `skipTrivia` / `readIdent` / `isIdentStart` / `REGEX_PREV_TOKENS` / `MULTI_CHAR_OPS` 与 `rewriteTopLevelDeclarations` 的 `braceStack` + 模板分段扫描结构，**不做任何纯正则替换**。
- 仅改写「表达式位置」的 `import(...)`；`import` 与 `(` 之间允许任意空白/换行/注释（`import /*c*/ ("x")`）。
- 新增 4 个专用跳过器 + 1 个通用平衡扫描器（`skipQuotedLiteral` / `skipRegexLiteral` / `skipTemplateLiteral` / `skipBalancedJs`），供模板插值递归与方法定义判定使用：
  - 单/双引号字符串、行/块注释、正则字面量（含 `[...]` 字符类内 `/`、转义 `/`）整体跳过；
  - 模板字面量静态文本原样保留，**`${ ... }` 插值内部正常重写**，支持任意层嵌套模板；
  - 数字字面量、`?.`（含 `cond ?.5 : 1` 三元消歧）、`...` 展开（与 `.` 属性访问区分）等 token 正确切分。
- **不误改判定**：
  - 前一有效 token 为 `.` / `?.` / `#` → 属性访问 `obj.import(...)`、`obj?.import(...)`、`this.#import(...)`，跳过；
  - `import` 后紧跟的不是 `(`（含 `import.meta`、静态 `import ... from ...`）→ 跳过；
  - 前一有效 token ∈ `{ , ; async get set static *` **且** 匹配 `)` 后紧跟 `{` → 对象/类方法定义（`{ import(x) {} }`、`class A { async import(x) {} }`、`class A { static *import(x) {} }`），跳过。**正因为要求「`)` 后紧跟 `{`」，`f(a, import("y"))` 这类参数位调用仍会被正确重写**（仅凭 prevToken 会误判）。
  - 标识符后缀 `myImport(` / `re_import(` 因 `readIdent` 取到完整单词而非 `import` 自然跳过。
- 早退：`typeof source !== 'string'` 或 `!source.includes('import')` 时原样返回（引用相同），其余情况逐字节复制未命中片段，输出与输入在未命中处完全一致。

**② 非 hardened（浏览器 `node:repl`）模式**

- 构造选项新增 `importResolver?: (specifier: string) => Promise<object> | object`（非函数值归一为 `null`）。
- 提供 `importResolver` 时，在 `server.context` 上 `Object.defineProperty(context, '__cxuImport', { value, writable: false, enumerable: false, configurable: false })`；helper 为 **`async specifier => { ... }`**，符合 ECMAScript 动态 `import()` 语义——**任何调用都返回 Promise，绝不同步 throw**：参数非字符串时以 `TypeError('import() 的模块名必须是字符串。')` **rejected**，否则 `return await importResolver(specifier)`（resolver 同步抛错/异步拒绝均以 rejected Promise 透出，调用方 `import("bad").catch(...)` 可正常捕获）。
- `evaluate(code)`：`rewriteTopLevelDeclarations(code)` → `rewriteDynamicImports(rewritten)` → 原 REPL 执行链路（含 `{ ... }` 块语句重试、末尾换行补全、`shouldSuppressResult`、`serializeEvalValue` 全部不变）。
- **未提供 `importResolver` 时行为 100% 不变**（不注入 helper、不做 import 改写），既有单测零回归。

**③ hardened（电脑侧 VM/JSON 桥）模式**

- `hardenedSource(code, { importLoader })` 在解析/包裹异步执行**之前**先跑 `rewriteDynamicImports(code)`，随后原有的 `{ ... }` 表达式尝试、Acorn 解析、`analyzeAst` 异步判定、顶层 `const/let/class` 改写、async IIFE 包裹逻辑完全沿用。
- `vm.Script({ importModuleDynamically() { throw new Error('Dynamic import is blocked by the computer REPL policy.'); } })` 与 `codeGeneration: { strings: false, wasm: false }` **原样保留**（纵深防御）。
- `HARDENED_BOOTSTRAP` 在注入 `__FACADE_SOURCE__` 之后检测本领域是否已有 `__cxuImport`：
  - facade 已安装 → `importLoader = true`，动态 import 走改写路径；
  - 未安装 → 在 VM 领域内定义只读不可覆写的 fail-closed 兜底，并把 `importLoader = false` 回传 Host。兜底同样是 **promise 形态**（返回以 `Dynamic import is blocked by the computer REPL policy.` 拒绝的 VM 领域 Promise，而非同步 throw），并在内部按既有 `call(...)` 的写法给该 Promise 挂一个 no-op 拒绝处理器——**保证未 `await`/未 `.catch` 的调用不会变成 unhandled rejection 拖垮 computer worker**，同时 `await`/`.catch` 的调用方仍能观察到拒绝。
  - bootstrap 返回值由「settle 函数」改为 `{ settle, importLoader }`（内部私有契约，`#evaluateHardened` 已同步；不影响任何外部消费方）。
- 允许 `facadeSource` 在隔离 VM 领域内自行 `Object.defineProperty(globalThis, '__cxuImport', {...})` 定义受控虚拟模块加载器：测试中已示范「用 `call(...)` 跨 JSON 边界向 Host 请求白名单模块，在 VM 内用 VM 领域的箭头函数构造并 `Object.freeze` 返回」，**Host 原始函数/对象/Error 一律不进入 VM**（VM 侧只拿到 JSON.parse 出来的本领域对象）。

### 6.2 关键设计决策（需 lead 知悉的一处收窄）

ticket §2.2 写的是「hardenedSource 先执行 rewriteDynamicImports」，字面上是无条件改写。实现改为**「仅当 VM 领域内存在 facade 安装的受控加载器时改写」**（`importLoader` 门控），原因：

- 既有且**禁止修改**的 `test/browser-config-repl-images.test.mjs` 断言 `async () => import("@oai/sky")` 必须 `rejects(/Dynamic import is blocked/)`。该用例的拒绝**来自解析期 `analyzeAst` 对 `ImportExpression` 的硬拦截**（函数体未被执行）。
- 若无条件改写，`async () => __cxuImport("@oai/sky")` 只是返回一个未调用的函数，不会抛错 → 该既有用例必然回归。
- 因此：**有受控加载器 → 改写 + 调用期拦截；无受控加载器 → 保持原解析期硬拦截路径（与改造前逐字节等价）**。两种形态下「未重写的动态 import」都仍由 `importModuleDynamically` / `analyzeAst` 兜底，安全边界不变。
- 对 Wave 2 的约束：`P10-03` 必须在 `facadeSource` 内定义 `__cxuImport`（只读不可覆写），否则 `import("@oai/sky")` 仍会被硬拦截。`P10-04` 只需给 `ReplEvaluator` 传 `importResolver`。

### 6.3 修改文件清单（严格限于 ticket §3 写域）

| 文件 | 变更 |
| --- | --- |
| `src/shared/repl-eval.mjs` | 修改（+420 / −8）：新增 `rewriteDynamicImports` 导出与词法辅助；`ReplEvaluator` 新增 `importResolver` 选项、非 hardened 模式只读 `__cxuImport` 注入与改写链路；`HARDENED_BOOTSTRAP` 新增受控加载器检测与 fail-closed 兜底、返回 `{ settle, importLoader }`；`hardenedSource(code, { importLoader })` 先改写再解析 |
| `test/repl-eval-import.test.mjs` | 新建（320 行，9 个用例，见 §6.4） |
| `docs/tickets/P10-02-repl-dynamic-import.md` | 回写本节证据 + 状态栏 |

未触碰：`src/computer/**`、`src/browser/**`、`src/host/**`、`src/index.mjs`、`client/**`、`docs/TRACKER.md`、`docs/PLAN.md`。

### 6.4 新增测试覆盖（`test/repl-eval-import.test.mjs`，9 用例）

1. **改写矩阵**：`import("x")`、`import /* a */ ("x")`、`import\n("x")`、`import(name)`、`await import(...)`、模板插值 `` `${await import("@oai/sky")}` ``、展开 `[...await import("x")]`、参数位 `f(a, import("y"))`、块语句 `{ import("x") }`、除法后 `10 / 2; import("x")`、嵌套模板、箭头函数体、三元两臂、以及两段原生 SKILL 初始化代码逐字符比对。
2. **不误改矩阵**（26 条）：单/双引号字符串（含 `\'` 转义）、模板静态文本、`//` 与 `/* */` 注释（含多行）、正则字面量（含 `[/]`、`\/`）、`obj.import` / `obj?.import` / `this.#import` / `myImport` / `re_import` / `import_`、`{ import(x) {} }`、`class A { async|static|*|get import(x) {} }`、`import.meta.url`、`{ import: 1 }`、`{ "import": 1 }`。
3. **纯函数/全函数性**：空串、非字符串入参、无 `import` 源码、自定义 `helperName`、不闭合模板/括号不抛错、`src/browser/repl-eval.mjs` 再导出同一函数。
4. **hardened · 原生 `computer-use/SKILL.md` 初始化 cell**：`if (!globalThis.sky) { const { sky } = await import("@oai/sky"); globalThis.sky = sky; }` → 下一 cell `typeof sky`/`globalThis.sky === sky`/`typeof sky.list_apps`/`Object.isFrozen(sky)` 全通过；重复执行同一 cell 不产生第二次模块加载；字符串里出现 `import("@oai/sky")` 不触发桥。
5. **hardened · 原生 `guidance.md` 形态**：`globalThis.apps`/`targetWindow`/`state` 跨 cell 持久化 + 裸标识读取；顶层 `{ ... }` 块作用域内含 `function` 声明、`await`、`try/catch`、`globalThis.state = null` 正确执行且无 `SyntaxError`；重复 cell 顶层 `let state` 重声明不报 `already been declared`。
6. **hardened · 白名单/逃逸**：`import("@oai/sky")` 放行；`node:fs` / `42` / `"constructor"` 全部拒绝且不触达桥；`({}).constructor.constructor` / `globalThis.constructor.constructor` / `__cxuImport.constructor.constructor` / 已加载模块与其方法上的 `.constructor.constructor` 全部 `Code generation from strings disallowed`；`process`/`require`/`__bridge` 均 `undefined`；`__cxuImport` 只读不可删（descriptor `writable/enumerable/configurable === false`）。
7. **hardened · 无 facade 加载器**：`await import(...)`、`async () => import(...)`、裸 `__cxuImport(...)` 三种形态均 `rejects(/Dynamic import is blocked/)` 且桥零调用（fail-closed 兜底生效）；兜底为 promise 形态——`__cxuImport("node:fs").catch(e => e.message)` 可拿到拒绝原因、`typeof __cxuImport("x").then === 'function'`（不同步 throw）；未 `await` 的调用（`__cxuImport("node:fs"); 1`）不产生 unhandled rejection、evaluator 继续可用。
8. **`node:repl` · 原生 `control-chrome/SKILL.md` 初始化 cell**：`const { setupBrowserRuntime } = await import("<abs>/scripts/browser-client.mjs"); const agent = await setupBrowserRuntime();` 返回当前 worker 同一个 `agent`（`await setupBrowserRuntime() === agent`），同一 cell 重复执行不报 `Identifier 'agent' has already been declared`；非白名单 `node:fs` 拒绝；**Promise 语义**：`import(123).catch(e => e.name) === 'TypeError'`、`import("node:fs").catch(e => e.message)` 拿到拒绝原因、`(() => { const p = import(123); return typeof p.then })() === 'function'`（证明无同步 throw）；`__cxuImport` 不可覆写/不可删除/不可枚举。
9. **`node:repl` · 无 `importResolver` 兼容性**：`typeof __cxuImport === 'undefined'`，普通 `const` + top-level await 行为不变。

### 6.5 实测命令输出

```console
$ node --check src/shared/repl-eval.mjs
$ echo $?
0
```

```console
$ node --test test/repl-eval-import.test.mjs test/browser-config-repl-images.test.mjs test/computer-cua-repl.test.mjs
✔ sanitizeCodexId preserves valid IDs and deterministically hashes invalid/long IDs (1.3673ms)
✔ BrowserConfigStore isolates per-session state in memory and blocks path traversal (1.7161ms)
✔ ReplEvaluator supports persistent bindings, top-level await, trailing comments, errors, and implicit images (62.5901ms)
✔ rewriteTopLevelDeclarations rewrites top-level const/let/class while preserving inner scopes, strings, templates, comments, and regexes (0.5419ms)
✔ ReplEvaluator supports redeclaring top-level const/let/class across calls, exposes cua, and suppresses auto-emitted duplicates (7.2311ms)
✔ unwrapDisplayBridgeArg unwraps browser-client displayBridge envelopes and ignores unrelated objects (0.2905ms)
✔ sanitizeResponseMeta omits inline base64 data URLs while keeping useful metadata (0.9368ms)
✔ hardened shared evaluator keeps the bridge and native objects out of model code (23.2011ms)
✔ images.mjs detects JPEG/PNG and rejects invalid or oversized payloads (0.6512ms)
✔ computer-only CUA setup, text/image output, redeclaration and VM-only reset (54.2279ms)
✔ facade denies forbidden targets, launches allowed apps and consumes timely owner observations (34.985ms)
✔ setup-method negotiation handles Window2 paste and AX options (22.3977ms)
✔ setup-method negotiation handles Window3 paste and AX options (18.218ms)
✔ native stop and uncertain input survive REPL catch and prevent further native work (21.2512ms)
✔ computer-only host rejects non-Sky RPC, OTP and foreign forms (16.9801ms)
✔ rewriteDynamicImports rewrites expression-position import() and preserves everything else (2.5495ms)
✔ rewriteDynamicImports never rewrites strings, templates, comments, regexes, properties, or method names (0.5973ms)
✔ rewriteDynamicImports is a pure, total function over arbitrary input (0.3084ms)
✔ hardened VM runs the native computer-use init cell and keeps globalThis.sky across cells (21.8092ms)
✔ hardened VM supports guidance.md block scopes, try/catch and globalThis.state across cells (8.4262ms)
✔ hardened VM enforces the module allow-list and keeps constructor escapes blocked (9.3343ms)
✔ hardened VM without a facade loader keeps hard-blocking every dynamic import (4.8991ms)
✔ node:repl runs the native control-chrome init cell, reuses the agent, and survives redeclaration (34.7939ms)
✔ node:repl without importResolver keeps the exact legacy behaviour (3.3634ms)
ℹ tests 24
ℹ suites 0
ℹ pass 24
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 362.6716
```

**附加全量回归**（超出 ticket 要求，用于证明零回归；与并行中的 `P10-01` 工作区共存）：

```console
$ node --test test/*.test.mjs
ℹ tests 422
ℹ pass 422
ℹ fail 0
ℹ skipped 0

$ node scripts/check.mjs
JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、本地化、图标与 Client 构建检查通过。
$ echo $?
0
```

> 说明：首次全量运行时 `test/host-skills.test.mjs` 出现过一次瞬时失败（`native-skills/.mirror-manifest.json.tmp-*` 的 write/rename 记录非空），重跑即全绿；该文件与 `src/host/**` 属并行 `P10-01` 写域，与本 ticket 改动无关（本 ticket 未触碰 `src/host/**`）。

### 6.6 Wave 2 消费提示

- **`P10-03`（电脑侧 `sky` facade）**：在 `facadeSource` 内 `Object.defineProperty(globalThis, '__cxuImport', { value: async specifier => {...}, writable: false, enumerable: false, configurable: false })`，只放行 `'@oai/sky'` 并返回 VM 领域内构造的 `Object.freeze({ sky })`；其余 specifier 抛 VM 领域 `Error`。**未安装该加载器时改写不会启用**（见 §6.2）。
- **`P10-04`（浏览器侧）**：给 `src/browser/worker.mjs` 的 `ReplEvaluator` 传 `importResolver`，白名单 `.../scripts/browser-client.mjs` → `Object.freeze({ setupBrowserRuntime: async () => agent })`；helper 已自动挂为只读 `globalThis.__cxuImport`，`rewriteTopLevelDeclarations` 保证 `const { setupBrowserRuntime }` / `const agent` 跨 cell 可重声明。

### 6.7 审阅修订记录（2026-12-01，lead 审阅后）

1. **动态 `import()` 的 Promise 语义（已修）**：非 hardened 模式的 `__cxuImport` 由同步函数改为 **`async specifier => { if (typeof specifier !== 'string') throw new TypeError(...); return await resolveImport(specifier); }`**——参数非法、resolver 同步抛错或异步拒绝，一律以 **rejected Promise** 透出，调用方 `import("bad").catch(...)` 可正常捕获（符合 ECMAScript：`import()` 恒返回 Promise，绝不同步 throw）。
2. **hardened 兜底同步改为 promise 形态**：未安装 facade 加载器时，只读兜底返回「以 `Dynamic import is blocked by the computer REPL policy.` 拒绝的 VM 领域 Promise」，并沿用既有 `call(...)` 的写法挂一个 no-op 拒绝处理器——未 `await`/未 `.catch` 的调用不会变成 unhandled rejection 拖垮 computer worker，而 `await`/`.catch` 的调用方仍能观察到拒绝（已用 `__cxuImport("node:fs"); 1` + 进程级 `unhandledRejection` 监听实测：无 unhandled、evaluator 继续可用）。
3. **新增断言**：`test/repl-eval-import.test.mjs` 补 `import(123).catch(e => e.name) === 'TypeError'`、`import("node:fs").catch(e => e.message) === 'Module import is not allowed: node:fs'`、`typeof import(123).then === 'function'`（证明无同步 throw）；hardened 兜底补 `__cxuImport("node:fs").catch(...)` 与「未 `await` 不产生 unhandled rejection」断言。
4. **复核**：`node --check src/shared/repl-eval.mjs` 通过；三文件验收 24/24 全绿；全量 `test/*.test.mjs` 422/422 全绿；`node scripts/check.mjs` 通过。§6.5 的实测输出已更新为修订后的运行结果。
