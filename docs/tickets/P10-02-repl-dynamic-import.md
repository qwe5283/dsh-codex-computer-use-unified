# Ticket P10-02 · 受控动态 `import()` 词法拦截器与 REPL 持久化适配

- **所属阶段**：P10 Wave 1（D23）
- **负责工作包**：WP-1 / WP-2（共享 REPL 评估引擎）
- **状态**：待派发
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

> 待子代理完工后在此填写实现摘要、修改文件清单与上述命令实测输出。
