import repl from 'node:repl';
import vm from 'node:vm';
import { PassThrough } from 'node:stream';
import { inspect } from 'node:util';
import { detectImageMediaType, isBinaryData, toBuffer } from './images.mjs';
import { fromWireError, toWireError } from './errors.mjs';

const DEFAULT_MAX_RESULT_CHARS = 80_000;

const IDENT_START_RE = /[$\p{ID_Start}_]/u;
const IDENT_CONT_RE = /[$\p{ID_Continue}\u200C\u200D]/u;

const REGEX_PREV_TOKENS = new Set([
  '(', '[', '{', '}', ',', ';', ':', '?', '!', '~', '=', '+', '-', '*', '/', '%',
  '&', '|', '^', '<', '>', '=>', '&&', '||', '??', '==', '!=', '===', '!==',
  '<=', '>=', '**', '<<', '>>', '>>>', '+=', '-=', '*=', '/=', '%=', '**=',
  '&=', '|=', '^=', '&&=', '||=', '??=', '<<=', '>>=', '>>>=',
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'in', 'instanceof',
  'of', 'await', 'yield', 'new', 'else', 'do',
]);

const CONTINUATION_PREV_TOKENS = new Set([
  '.', '?.', '=', ',', '(', '[', '+', '-', '*', '/', '%', '&', '|', '^',
  '!', '~', '?', ':', '=>', '&&', '||', '??', '==', '!=', '===', '!==',
  '<=', '>=', '**', '<<', '>>', '>>>', '+=', '-=', '*=', '/=', '%=', '**=',
  '&=', '|=', '^=', '&&=', '||=', '??=', '<<=', '>>=', '>>>=',
  'return', 'throw', 'await', 'yield', 'new', 'typeof', 'void', 'delete',
  'in', 'instanceof', 'case', 'else', 'do', 'export', 'import',
]);

const MULTI_CHAR_OPS = [
  '>>>=', '===', '!==', '>>>', '&&=', '||=', '??=', '**=', '<<=', '>>=',
  '=>', '?.', '&&', '||', '??', '==', '!=', '<=', '>=', '**', '<<', '>>',
  '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
];

function isIdentStart(ch) {
  return Boolean(ch) && IDENT_START_RE.test(ch);
}

function isIdentContinue(ch) {
  return Boolean(ch) && IDENT_CONT_RE.test(ch);
}

function skipTrivia(source, start) {
  let pos = start;
  let hasNewline = false;
  const len = source.length;
  while (pos < len) {
    const ch = source[pos];
    if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' || ch === '\uFEFF') {
      pos += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      hasNewline = true;
      pos += 1;
      continue;
    }
    if (ch === '/' && source[pos + 1] === '/') {
      pos += 2;
      while (pos < len && source[pos] !== '\n' && source[pos] !== '\r') pos += 1;
      continue;
    }
    if (ch === '/' && source[pos + 1] === '*') {
      pos += 2;
      while (pos < len && !(source[pos] === '*' && source[pos + 1] === '/')) {
        if (source[pos] === '\n' || source[pos] === '\r') hasNewline = true;
        pos += 1;
      }
      if (pos < len) pos += 2;
      continue;
    }
    break;
  }
  return { nextPos: pos, hasNewline };
}

function readIdent(source, start) {
  let end = start;
  if (!isIdentStart(source[end])) return null;
  end += 1;
  while (end < source.length && isIdentContinue(source[end])) end += 1;
  return { word: source.slice(start, end), end };
}

/**
 * Rewrite top-level `const` / `let` declarations to `var` (and top-level `class Name` to
 * `var Name = class Name`) so repeated `codex_browser_js` calls can redeclare bindings in the
 * persistent REPL context without triggering `SyntaxError: Identifier '...' has already been declared`.
 *
 * Scoped declarations inside blocks, functions, loops, template expressions, strings, comments,
 * and regex literals are left completely untouched.
 */
export function rewriteTopLevelDeclarations(source) {
  if (typeof source !== 'string' || (!source.includes('const') && !source.includes('let') && !source.includes('class'))) {
    return source;
  }

  let out = '';
  let i = 0;
  const len = source.length;
  let parenDepth = 0;
  let bracketDepth = 0;
  const braceStack = [];
  let prevToken = null;
  let sawNewline = false;

  const isTopLevel = () => parenDepth === 0 && bracketDepth === 0 && braceStack.length === 0;
  const canStartDecl = () => (
    prevToken === null
    || prevToken === ';'
    || prevToken === '}'
    || (sawNewline && !CONTINUATION_PREV_TOKENS.has(prevToken))
  );

  const scanTemplatePart = start => {
    let pos = start;
    while (pos < len) {
      const ch = source[pos];
      if (ch === '\\' && pos + 1 < len) {
        out += source.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (ch === '`') {
        out += '`';
        prevToken = 'literal';
        sawNewline = false;
        return pos + 1;
      }
      if (ch === '$' && source[pos + 1] === '{') {
        out += '${';
        braceStack.push('template');
        prevToken = '{';
        sawNewline = false;
        return pos + 2;
      }
      out += ch;
      pos += 1;
    }
    prevToken = 'literal';
    sawNewline = false;
    return pos;
  };

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' || ch === '\uFEFF') {
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      out += ch;
      sawNewline = true;
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && source[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i += 1;
      out += source.slice(start, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n' || source[i] === '\r') sawNewline = true;
        i += 1;
      }
      if (i < len) i += 2;
      out += source.slice(start, i);
      continue;
    }

    // String literals
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (source[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        const cur = source[i];
        i += 1;
        if (cur === quote || cur === '\n' || cur === '\r') break;
      }
      out += source.slice(start, i);
      prevToken = 'literal';
      sawNewline = false;
      continue;
    }

    // Template literal
    if (ch === '`') {
      out += '`';
      i = scanTemplatePart(i + 1);
      continue;
    }

    // Regex literal vs division operator
    if (ch === '/' && (prevToken === null || REGEX_PREV_TOKENS.has(prevToken))) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < len) {
        const cur = source[i];
        if (cur === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (cur === '\n' || cur === '\r') break;
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        else if (cur === '/' && !inClass) {
          i += 1;
          while (i < len && /[a-zA-Z]/.test(source[i])) i += 1;
          break;
        }
        i += 1;
      }
      out += source.slice(start, i);
      prevToken = 'literal';
      sawNewline = false;
      continue;
    }

    // Number literals
    if (ch >= '0' && ch <= '9') {
      const start = i;
      i += 1;
      while (i < len && /[0-9a-zA-Z_.]/.test(source[i])) {
        if ((source[i] === 'e' || source[i] === 'E') && (source[i + 1] === '+' || source[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i += 1;
      }
      out += source.slice(start, i);
      prevToken = 'literal';
      sawNewline = false;
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      const { word, end } = readIdent(source, i);
      if (isTopLevel() && canStartDecl()) {
        if (word === 'const' || word === 'let') {
          const { nextPos } = skipTrivia(source, end);
          const nextCh = source[nextPos];
          if (nextCh === '{' || nextCh === '[' || isIdentStart(nextCh)) {
            out += 'var';
            prevToken = 'var';
            sawNewline = false;
            i = end;
            continue;
          }
        } else if (word === 'class') {
          const { nextPos } = skipTrivia(source, end);
          const nextIdent = readIdent(source, nextPos);
          if (nextIdent && nextIdent.word !== 'extends') {
            const afterName = skipTrivia(source, nextIdent.end);
            const afterCh = source[afterName.nextPos];
            const afterIdent = readIdent(source, afterName.nextPos);
            if (afterCh === '{' || afterIdent?.word === 'extends') {
              out += `var ${nextIdent.word} = class`;
              prevToken = 'class';
              sawNewline = false;
              i = end;
              continue;
            }
          }
        }
      }
      out += word;
      prevToken = word;
      sawNewline = false;
      i = end;
      continue;
    }

    // Grouping delimiters
    if (ch === '(') {
      parenDepth += 1;
      out += ch;
      prevToken = ch;
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      out += ch;
      prevToken = ch;
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      out += ch;
      prevToken = ch;
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth -= 1;
      out += ch;
      prevToken = ch;
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceStack.push('brace');
      out += ch;
      prevToken = ch;
      sawNewline = false;
      i += 1;
      continue;
    }
    if (ch === '}') {
      out += ch;
      if (braceStack.length > 0 && braceStack.pop() === 'template') {
        i = scanTemplatePart(i + 1);
      } else {
        prevToken = ch;
        sawNewline = false;
        i += 1;
      }
      continue;
    }

    // Multi-char operators (avoid splitting `?.`, `=>`, `++`, `--`, etc.)
    let matchedOp = null;
    for (const op of MULTI_CHAR_OPS) {
      if (source.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      // `?.` followed by a digit (e.g. `cond ?.5 : 1`) is ternary `?` + `.5`, not optional chaining.
      if (matchedOp === '?.' && source[i + 2] >= '0' && source[i + 2] <= '9') {
        out += '?';
        prevToken = '?';
        sawNewline = false;
        i += 1;
      } else {
        out += matchedOp;
        prevToken = matchedOp;
        sawNewline = false;
        i += matchedOp.length;
      }
      continue;
    }

    out += ch;
    prevToken = ch;
    sawNewline = false;
    i += 1;
  }

  return out;
}

/**
 * Previous significant tokens that can precede a *method definition* named `import`
 * (`{ import(x) {} }`, `class C { async import(x) {} }`, `class C { static import(x) {} }`).
 * A method definition is only assumed when the matching `)` is followed by `{`, so an ordinary
 * call in an argument list (`f(a, import("x"))`) is still rewritten.
 */
const IMPORT_METHOD_PREV_TOKENS = new Set(['{', ',', ';', 'async', 'get', 'set', 'static', '*']);

/** Characters after which a `/` starts a regex literal rather than a division operator. */
const REGEX_PREV_CHARS = new Set([
  '(', '[', '{', '}', ',', ';', ':', '?', '!', '~', '=', '+', '-', '*', '/', '%',
  '&', '|', '^', '<', '>',
]);

const IMPORT_HELPER_NAME = '__cxuImport';

function skipQuotedLiteral(source, start) {
  const quote = source[start];
  let pos = start + 1;
  const len = source.length;
  while (pos < len) {
    if (source[pos] === '\\' && pos + 1 < len) {
      pos += 2;
      continue;
    }
    const ch = source[pos];
    pos += 1;
    if (ch === quote || ch === '\n' || ch === '\r') break;
  }
  return pos;
}

function skipRegexLiteral(source, start) {
  const len = source.length;
  let pos = start + 1;
  let inClass = false;
  while (pos < len) {
    const ch = source[pos];
    if (ch === '\\' && pos + 1 < len) {
      pos += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') break;
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      pos += 1;
      while (pos < len && /[a-zA-Z]/.test(source[pos])) pos += 1;
      return pos;
    }
    pos += 1;
  }
  return pos;
}

/**
 * Index just past the delimiter closing the `open` at `openIndex`, or `-1` when unbalanced.
 * Strings, templates, comments and regex literals are skipped; nested `open`/`close` pairs count.
 */
function skipBalancedJs(source, openIndex, open, close) {
  const len = source.length;
  let pos = openIndex + 1;
  let depth = 1;
  let prev = open;
  while (pos < len) {
    const ch = source[pos];
    if (ch === '\'' || ch === '"') {
      pos = skipQuotedLiteral(source, pos);
      prev = 'literal';
      continue;
    }
    if (ch === '`') {
      pos = skipTemplateLiteral(source, pos);
      prev = 'literal';
      continue;
    }
    if (ch === '/' && source[pos + 1] === '/') {
      pos += 2;
      while (pos < len && source[pos] !== '\n' && source[pos] !== '\r') pos += 1;
      continue;
    }
    if (ch === '/' && source[pos + 1] === '*') {
      pos += 2;
      while (pos < len && !(source[pos] === '*' && source[pos + 1] === '/')) pos += 1;
      if (pos < len) pos += 2;
      continue;
    }
    if (ch === '/' && REGEX_PREV_CHARS.has(prev)) {
      pos = skipRegexLiteral(source, pos);
      prev = 'literal';
      continue;
    }
    if (ch === open) {
      depth += 1;
      prev = ch;
      pos += 1;
      continue;
    }
    if (ch === close) {
      depth -= 1;
      prev = ch;
      pos += 1;
      if (depth === 0) return pos;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' || ch === '\uFEFF'
      || ch === '\n' || ch === '\r') {
      pos += 1;
      continue;
    }
    prev = ch;
    pos += 1;
  }
  return -1;
}

function skipTemplateLiteral(source, start) {
  const len = source.length;
  let pos = start + 1;
  while (pos < len) {
    const ch = source[pos];
    if (ch === '\\' && pos + 1 < len) {
      pos += 2;
      continue;
    }
    if (ch === '`') return pos + 1;
    if (ch === '$' && source[pos + 1] === '{') {
      // Skip the `${ ... }` interpolation; unbalanced input just consumes the rest.
      const end = skipBalancedJs(source, pos + 1, '{', '}');
      pos = end < 0 ? len : end;
      continue;
    }
    pos += 1;
  }
  return pos;
}

/** Index just past the `)` matching the `(` at `openIndex`, or `-1` when unbalanced. */
function findClosingParen(source, openIndex) {
  return skipBalancedJs(source, openIndex, '(', ')');
}


function isDynamicImportCall(source, afterWord, prevToken) {
  // `obj.import(...)`, `obj?.import(...)` and private fields `this.#import(...)` are property access.
  if (prevToken === '.' || prevToken === '?.' || prevToken === '#') return false;
  // `import.meta` / static `import ... from ...` never have `(` right after the keyword.
  const { nextPos } = skipTrivia(source, afterWord);
  if (source[nextPos] !== '(') return false;
  if (!IMPORT_METHOD_PREV_TOKENS.has(prevToken)) return true;
  // `{ import(x) {} }` / `class C { async import(x) {} }`: a `{` after the parameter list means a method.
  const closePos = findClosingParen(source, nextPos);
  if (closePos < 0) return true;
  const { nextPos: afterParams } = skipTrivia(source, closePos);
  return source[afterParams] !== '{';
}

/**
 * Rewrite expression-position dynamic `import(...)` calls into a controlled helper call
 * (`__cxuImport(...)` by default) so the hardened VM never needs `--experimental-vm-modules`.
 *
 * Only expression-position dynamic imports are rewritten. String literals, the static text of
 * template literals (interpolations `${ ... }` *are* rewritten), line/block comments, regex
 * literals, property access (`obj.import`, `obj?.import`, `#import`), method declarations
 * (`{ import(x) {} }`, `class C { async import(x) {} }`), identifier suffixes (`myImport(`) and
 * `import.meta` are all preserved byte for byte.
 */
export function rewriteDynamicImports(source, helperName = IMPORT_HELPER_NAME) {
  if (typeof source !== 'string' || !source.includes('import')) return source;

  let out = '';
  let i = 0;
  const len = source.length;
  let prevToken = null;
  const braceStack = [];

  const scanTemplatePart = start => {
    let pos = start;
    while (pos < len) {
      const ch = source[pos];
      if (ch === '\\' && pos + 1 < len) {
        out += source.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (ch === '`') {
        out += '`';
        prevToken = 'literal';
        return pos + 1;
      }
      if (ch === '$' && source[pos + 1] === '{') {
        out += '${';
        braceStack.push('template');
        prevToken = '{';
        return pos + 2;
      }
      out += ch;
      pos += 1;
    }
    prevToken = 'literal';
    return pos;
  };

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f' || ch === '\uFEFF') {
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      out += ch;
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && source[i + 1] === '/') {
      const start = i;
      i += 2;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') i += 1;
      out += source.slice(start, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
      out += source.slice(start, i);
      continue;
    }

    // String literals
    if (ch === '\'' || ch === '"') {
      const start = i;
      i = skipQuotedLiteral(source, i);
      out += source.slice(start, i);
      prevToken = 'literal';
      continue;
    }

    // Template literal (static text is copied verbatim; `${ ... }` is scanned as code)
    if (ch === '`') {
      out += '`';
      i = scanTemplatePart(i + 1);
      continue;
    }

    // Regex literal vs division operator
    if (ch === '/' && (prevToken === null || REGEX_PREV_TOKENS.has(prevToken))) {
      const start = i;
      i = skipRegexLiteral(source, i);
      out += source.slice(start, i);
      prevToken = 'literal';
      continue;
    }

    // Number literals
    if (ch >= '0' && ch <= '9') {
      const start = i;
      i += 1;
      while (i < len && /[0-9a-zA-Z_.]/.test(source[i])) {
        if ((source[i] === 'e' || source[i] === 'E') && (source[i + 1] === '+' || source[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i += 1;
      }
      out += source.slice(start, i);
      prevToken = 'literal';
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      const { word, end } = readIdent(source, i);
      if (word === 'import' && isDynamicImportCall(source, end, prevToken)) {
        out += helperName;
        prevToken = helperName;
        i = end;
        continue;
      }
      out += word;
      prevToken = word;
      i = end;
      continue;
    }

    // Grouping delimiters
    if (ch === '(' || ch === '[') {
      out += ch;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === ')' || ch === ']') {
      out += ch;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceStack.push('brace');
      out += ch;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === '}') {
      out += ch;
      if (braceStack.length > 0 && braceStack.pop() === 'template') {
        i = scanTemplatePart(i + 1);
      } else {
        prevToken = ch;
        i += 1;
      }
      continue;
    }

    // Spread `...` must not be confused with `.` property access.
    if (ch === '.' && source.startsWith('...', i)) {
      out += '...';
      prevToken = '...';
      i += 3;
      continue;
    }

    // Multi-char operators (avoid splitting `?.`, `=>`, `++`, `--`, etc.)
    let matchedOp = null;
    for (const op of MULTI_CHAR_OPS) {
      if (source.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      // `?.` followed by a digit (e.g. `cond ?.5 : 1`) is ternary `?` + `.5`, not optional chaining.
      if (matchedOp === '?.' && source[i + 2] >= '0' && source[i + 2] <= '9') {
        out += '?';
        prevToken = '?';
        i += 1;
      } else {
        out += matchedOp;
        prevToken = matchedOp;
        i += matchedOp.length;
      }
      continue;
    }

    out += ch;
    prevToken = ch;
    i += 1;
  }

  return out;
}

export function formatConsoleArgs(args) {
  return args.map(arg => (
    typeof arg === 'string'
      ? arg
      : inspect(arg, { depth: 4, maxArrayLength: 50, maxStringLength: 4000, breakLength: 100 })
  )).join(' ');
}

/**
 * Unwrap `@oai/browser-desktop`'s `displayBridge.displayValue` envelope
 * (`{ type: 'value' | 'object' | 'error' | 'function', value }`) into plain text
 * so `tab.ax.write()` emits raw AX trees rather than an `util.inspect()` object dump.
 */
export function unwrapDisplayBridgeArg(arg) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return null;
  const keys = Object.keys(arg);
  if (keys.length !== 2 || !keys.includes('type') || !keys.includes('value')) return null;
  if (arg.type === 'value') {
    return typeof arg.value === 'string' ? arg.value : String(arg.value);
  }
  if (arg.type === 'object' && typeof arg.value === 'string') {
    return arg.value;
  }
  if (arg.type === 'error' && typeof arg.value === 'string') {
    return `[error] ${arg.value}`;
  }
  if (arg.type === 'function' && arg.value === undefined) {
    return '[Function]';
  }
  return null;
}

export function serializeEvalValue(value, { onImplicitImage, maxChars = DEFAULT_MAX_RESULT_CHARS } = {}) {
  if (value === undefined) return { hasValue: false, value: null };
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return { hasValue: true, value };
  }
  if (typeof value === 'string') {
    if (value.length <= maxChars) return { hasValue: true, value };
    return {
      hasValue: true,
      value: `${value.slice(0, maxChars)}\n... [truncated ${value.length - maxChars} chars]`,
      truncated: true,
    };
  }
  if (isBinaryData(value)) {
    const buf = toBuffer(value);
    const mediaType = detectImageMediaType(buf);
    if (mediaType && typeof onImplicitImage === 'function') {
      const recorded = onImplicitImage(buf);
      return {
        hasValue: true,
        value: {
          type: 'image',
          ...recorded,
          note: '返回值本身是图片二进制，已自动作为 DSH 截图附件返回。',
        },
      };
    }
    return {
      hasValue: true,
      value: {
        type: 'binary',
        bytes: buf.length,
        previewBase64: buf.subarray(0, 64).toString('base64'),
      },
    };
  }

  try {
    const seen = new WeakSet();
    const json = JSON.stringify(value, (_key, item) => {
      if (typeof item === 'bigint') return `${item}n`;
      if (isBinaryData(item)) {
        const b = toBuffer(item);
        return `[Binary ${b.length} bytes]`;
      }
      if (item && typeof item === 'object') {
        if (seen.has(item)) return '[Circular]';
        seen.add(item);
      }
      return item;
    });
    if (json !== undefined) {
      if (json.length <= maxChars) {
        return { hasValue: true, value: JSON.parse(json) };
      }
      return {
        hasValue: true,
        value: `${json.slice(0, maxChars)}... [truncated ${json.length - maxChars} chars]`,
        truncated: true,
      };
    }
  } catch {}

  const inspected = inspect(value, { depth: 4, maxArrayLength: 50, maxStringLength: 4000, breakLength: 100 });
  return {
    hasValue: true,
    value: inspected.length > maxChars ? `${inspected.slice(0, maxChars)}\n... [truncated]` : inspected,
    truncated: inspected.length > maxChars,
  };
}

const HARDENED_BOOTSTRAP = String.raw`
(() => {
  'use strict';
  const hostBridge = globalThis.__bridge;
  const notify = globalThis.__notify;
  delete globalThis.__bridge;
  delete globalThis.__notify;
  const { parse, stringify } = JSON;
  const { apply } = Reflect;
  const NativePromise = Promise;
  const { resolve } = NativePromise;
  const { then } = NativePromise.prototype;
  const SafeError = Error;
  Object.defineProperty(Error, 'prepareStackTrace', { value: undefined });
  Object.defineProperty(globalThis, 'Error', { value: Error, configurable: false, writable: false });
  Object.defineProperty(NativePromise.prototype, 'constructor', { value: NativePromise, writable: false, configurable: false });
  Object.defineProperty(NativePromise, Symbol.species, { value: NativePromise, configurable: false });
  const call = (method, args = {}) => {
    const promise = new NativePromise((accept, reject) => {
      let returned;
      try { returned = hostBridge(method, stringify(args)); }
      catch { reject(new SafeError('Invalid facade arguments.')); return; }
      apply(then, apply(resolve, NativePromise, [returned]), [text => {
        const reply = parse(text);
        if (reply.ok) accept(reply.value);
        else {
          const error = new SafeError(reply.error);
          error.code = reply.code;
          error.outcome = reply.outcome;
          error.details = reply.details;
          reject(error);
        }
      }]);
    });
    apply(then, promise, [undefined, () => {}]);
    return promise;
  };
  const text = value => {
    if (typeof value === 'string') return value;
    try { return stringify(value) ?? String(value); } catch { return String(value); }
  };
  const write = value => { void call('write', { value: text(value) }); };
  Object.defineProperty(globalThis, 'console', { value: Object.freeze({
    log: (...args) => write(args.map(text).join(' ')),
    info: (...args) => write(args.map(text).join(' ')),
    debug: (...args) => write('[debug] ' + args.map(text).join(' ')),
    warn: (...args) => write('[warn] ' + args.map(text).join(' ')),
    error: (...args) => write('[error] ' + args.map(text).join(' ')),
  }) });
  const imageValue = value => {
    const raw = value?.bytes ?? value;
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw)
      : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null;
    if (!bytes) return value;
    if (bytes.length > 24 * 1024 * 1024) throw new SafeError('Image exceeds the size limit.');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let data = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
      data += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)]
        + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : '=')
        + (i + 2 < bytes.length ? alphabet[c & 63] : '=');
    }
    return { data, mediaType: value?.mimeType };
  };
  Object.defineProperty(globalThis, 'nodeRepl', { value: Object.freeze({
    write,
    emitImage: value => call('emitImage', { value: imageValue(value) }),
  }) });
  __FACADE_SOURCE__
  // A facade may install its own controlled module loader in this realm; otherwise install a
  // read-only blocker so a stray __cxuImport(...) still fails closed instead of being undefined.
  const importLoader = typeof globalThis.__cxuImport === 'function';
  if (!importLoader && !('__cxuImport' in globalThis)) {
    // Dynamic import() always yields a promise, so the blocker rejects rather than throwing.
    // The no-op handler keeps an un-awaited call from becoming an unhandled rejection that would
    // take down the computer worker; awaiting the same promise still observes the rejection.
    function __cxuImport() {
      const promise = new NativePromise((_accept, reject) => {
        reject(new SafeError('Dynamic import is blocked by the computer REPL policy.'));
      });
      apply(then, promise, [undefined, () => {}]);
      return promise;
    }
    Object.defineProperty(globalThis, '__cxuImport', {
      value: __cxuImport,
      writable: false,
      enumerable: false,
      configurable: false,
    });
  }
  const settle = async (id, value, thrown) => {
    try {
      if (thrown) throw value;
      const result = await value;
      const json = stringify(result, (_key, item) => typeof item === 'bigint' ? String(item) + 'n' : item);
      if (json === undefined) notify(id, '{"hasValue":false,"value":null}');
      else if (json.length > 80000) notify(id, stringify({ hasValue: true, value: json.slice(0, 80000) + '… [truncated]', truncated: true }));
      else notify(id, '{"hasValue":true,"value":' + json + '}');
    } catch (error) {
      try {
        notify(id, stringify({ rejected: true, message: String(error?.message ?? error),
          code: error?.code, outcome: error?.outcome, details: error?.details }));
      } catch { notify(id, '{"rejected":true,"message":"JavaScript evaluation failed."}'); }
    }
  };
  return { settle, importLoader };
})();
`;

let parseScript;
function parseHardened(source) {
  // Node's own REPL ships Acorn. Compile only that fixed, bundled source inside a separate realm.
  if (!parseScript) {
    const bundled = process.binding('natives')['internal/deps/acorn/acorn/dist/acorn'];
    if (typeof bundled !== 'string') throw new Error('The Node JavaScript parser is unavailable.');
    parseScript = vm.runInNewContext(`${bundled}\nacorn.parse`, {}, { filename: 'node-bundled-acorn.js' });
  }
  return parseScript(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true });
}

function analyzeAst(ast) {
  let async = false;
  const visit = (node, inFunction = false) => {
    if (node.type === 'ImportExpression') throw new SyntaxError('Dynamic import is blocked by the computer REPL policy.');
    if (!inFunction && (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await))) async = true;
    const nested = inFunction || /Function(?:Expression|Declaration)$/.test(node.type);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child?.type) visit(child, nested);
      } else if (value?.type) visit(value, nested);
    }
  };
  visit(ast);
  return async;
}

function collectBindings(pattern, names) {
  switch (pattern.type) {
    case 'Identifier': names.add(pattern.name); break;
    case 'RestElement': collectBindings(pattern.argument, names); break;
    case 'AssignmentPattern': collectBindings(pattern.left, names); break;
    case 'ArrayPattern':
      for (const element of pattern.elements) if (element) collectBindings(element, names);
      break;
    case 'ObjectPattern':
      for (const property of pattern.properties) collectBindings(property.value ?? property, names);
      break;
  }
}

function hardenedSource(code, { importLoader = false } = {}) {
  // When the VM realm has a controlled module loader, expression-position `import(...)` is rewritten
  // to `__cxuImport(...)` before parsing (zero experimental flags). Without a loader the source is
  // left untouched so `analyzeAst` keeps hard-blocking dynamic imports (including ones that never run).
  let source = importLoader ? rewriteDynamicImports(code) : code;
  let ast;
  if (source.trim().startsWith('{')) {
    const expression = `(${source.trimEnd().replace(/;$/, '')}\n)`;
    try { ast = parseHardened(expression); source = expression; } catch {}
  }
  ast ??= parseHardened(source);
  const async = analyzeAst(ast);
  const bindings = new Set();
  const replacements = [];
  const last = ast.body.at(-1);
  for (const node of ast.body) {
    if (node.type === 'VariableDeclaration') {
      if (!async) {
        if (node.kind !== 'var') replacements.push([node.start, node.start + node.kind.length, 'var']);
        continue;
      }
      const assignments = [];
      for (const item of node.declarations) {
        collectBindings(item.id, bindings);
        if (item.init) assignments.push(`(${source.slice(item.id.start, item.id.end)} = ${source.slice(item.init.start, item.init.end)})`);
      }
      replacements.push([node.start, node.end, assignments.length ? `void (${assignments.join(', ')});` : ';']);
    } else if (node.type === 'ClassDeclaration') {
      const name = node.id.name;
      if (async) bindings.add(name);
      replacements.push([node.start, node.end, `${async ? '' : 'var '}${name} = ${source.slice(node.start, node.end)};`]);
    } else if (async && node.type === 'FunctionDeclaration') {
      bindings.add(node.id.name);
      replacements.push([node.start, node.end, `${node.id.name} = ${source.slice(node.start, node.end)};`]);
    } else if (async && node === last && node.type === 'ExpressionStatement') {
      // The statement may already be parenthesized and its expression range omits those parentheses.
      replacements.push([node.start, node.end, `return (${source.slice(node.start, node.end).trimEnd().replace(/;$/, '')}\n);`]);
    }
  }
  for (const [start, end, replacement] of replacements.reverse()) {
    source = source.slice(0, start) + replacement + source.slice(end);
  }
  if (!async) return source;
  return `${bindings.size ? `var ${[...bindings].join(', ')};` : ''}\n(async () => {\n${source}\n})()`;
}
export class ReplEvaluator {
  constructor({
    agent,
    cua = null,
    sandboxNodeRepl,
    onLog = () => {},
    onImplicitImage = null,
    shouldSuppressResult = null,
    hardened = false,
    bridge = null,
    facadeSource = '',
    importResolver = null,
  } = {}) {
    this.agent = agent;
    this.cua = cua;
    this.sandboxNodeRepl = sandboxNodeRepl;
    this.onLog = onLog;
    this.onImplicitImage = onImplicitImage;
    this.shouldSuppressResult = shouldSuppressResult;
    this.hardened = hardened;
    this.bridge = bridge;
    this.facadeSource = facadeSource;
    this.importResolver = typeof importResolver === 'function' ? importResolver : null;
    this.importLoader = false;
    this.context = null;
    this.pending = new Map();
    this.nextId = 0;
    this.server = null;
    this.closed = false;
    if (hardened && typeof bridge?.dispatch !== 'function') throw new TypeError('Hardened REPL requires a JSON bridge.');
    this.#createServer();
  }

  #createServer() {
    if (this.hardened) {
      this.bridge.clearEphemeralState?.();
      const context = vm.createContext(Object.assign(Object.create(null), {
        __bridge: async (method, wire) => {
          try {
            if (context !== this.context || typeof method !== 'string' || typeof wire !== 'string') {
              throw new TypeError('Invalid facade request.');
            }
            const value = JSON.parse(await this.bridge.dispatch(method, wire));
            return JSON.stringify({ ok: true, value });
          } catch (error) {
            return JSON.stringify({ ok: false, ...toWireError(error) });
          }
        },
        __notify: (id, wire) => {
          if (context === this.context && typeof wire === 'string') this.pending.get(id)?.(wire);
        },
      }), { codeGeneration: { strings: false, wasm: false } });
      const bootstrap = HARDENED_BOOTSTRAP.replace('__FACADE_SOURCE__', () => this.facadeSource);
      const boot = new vm.Script(bootstrap).runInContext(context, { timeout: 1000 });
      this.settle = boot.settle;
      // The facade opts into controlled `import()` by installing `globalThis.__cxuImport` in this realm.
      this.importLoader = boot.importLoader === true;
      this.context = context;
      this.server = {};
      return;
    }
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const server = repl.start({
      input,
      output,
      terminal: false,
      useGlobal: false,
      ignoreUndefined: true,
      prompt: '',
    });

    const emitLog = (prefix, args) => {
      const formatted = formatConsoleArgs(args);
      this.onLog(prefix ? `${prefix} ${formatted}` : formatted);
    };

    const capturedConsole = Object.freeze({
      log: (...args) => emitLog('', args),
      info: (...args) => emitLog('', args),
      debug: (...args) => emitLog('[debug]', args),
      warn: (...args) => emitLog('[warn]', args),
      error: (...args) => emitLog('[error]', args),
      dir: (obj, opts) => this.onLog(inspect(obj, { depth: 4, ...opts })),
    });

    Object.assign(server.context, {
      agent: this.agent,
      ...(this.cua ? { cua: this.cua } : {}),
      nodeRepl: this.sandboxNodeRepl,
      console: capturedConsole,
      Buffer,
      Uint8Array,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      AbortController,
      AbortSignal,
      setTimeout,
      clearTimeout,
      structuredClone,
      atob,
      btoa,
    });

    if (this.importResolver) {
      const resolveImport = this.importResolver;
      // Read-only, non-configurable: model code can neither overwrite nor delete the controlled loader.
      // `async` keeps native `import()` semantics: every call returns a promise, so an invalid
      // specifier or a throwing resolver surfaces as a rejected promise (never a synchronous throw).
      Object.defineProperty(server.context, IMPORT_HELPER_NAME, {
        value: async specifier => {
          if (typeof specifier !== 'string') {
            throw new TypeError('import() 的模块名必须是字符串。');
          }
          return await resolveImport(specifier);
        },
        writable: false,
        enumerable: false,
        configurable: false,
      });
    }

    this.server = server;
  }

  reset() {
    if (this.closed) return;
    try {
      this.server?.close();
    } catch {}
    this.#createServer();
  }

  async #evaluateHardened(code, signal) {
    const context = this.context;
    const source = hardenedSource(code, { importLoader: this.importLoader });
    const script = new vm.Script(source, {
      filename: 'codex-computer-use.js',
      importModuleDynamically() { throw new Error('Dynamic import is blocked by the computer REPL policy.'); },
    });
    const id = ++this.nextId;
    let onAbort;
    const result = new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, wire => {
        try { resolve(JSON.parse(wire)); } catch (error) { reject(error); }
      });
      let value;
      let threw = false;
      try { value = script.runInContext(context, { timeout: 1000 }); }
      catch (error) { value = error; threw = true; }
      this.settle(id, value, threw);
    });
    try {
      const response = await result;
      if (response.rejected) throw fromWireError({ ...response, error: response.message });
      return response;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.pending.delete(id);
    }
  }

  async evaluate(code, { signal } = {}) {
    if (this.closed || !this.server) {
      throw new Error('REPL evaluator is closed.');
    }
    if (typeof code !== 'string' || !code.trim()) {
      throw new TypeError('code 必须是非空 JavaScript 字符串。');
    }
    signal?.throwIfAborted();
    if (this.hardened) return this.#evaluateHardened(code, signal);

    // Rewrite top-level `const`/`let`/`class` to redeclarable `var` bindings so repeated
    // calls do not fail with `SyntaxError: Identifier '...' has already been declared`.
    let rewritten = rewriteTopLevelDeclarations(code);
    // With a controlled `importResolver` the read-only `__cxuImport` helper is installed in the REPL
    // context, so dynamic imports are redirected through it. Without a resolver nothing changes.
    if (this.importResolver) rewritten = rewriteDynamicImports(rewritten);
    // Ensure a trailing newline so Node's internal processTopLevelAwait does not
    // append closing parens onto a trailing single-line `// comment`.
    const source = rewritten.endsWith('\n') ? rewritten : `${rewritten}\n`;
    const server = this.server;

    const runEval = inputSource => new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        server._domain?.removeListener('error', onDomainError);
        signal?.removeEventListener('abort', onAbort);
        fn(val);
      };
      const onDomainError = error => done(reject, error);
      const onAbort = () => done(reject, signal.reason instanceof Error ? signal.reason : new Error('JS 执行已取消。'));

      server._domain?.once('error', onDomainError);
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        server.eval(inputSource, server.context, 'codex-browser-use.js', (err, result) => {
          if (err) done(reject, err);
          else done(resolve, result);
        });
      } catch (err) {
        done(reject, err);
      }
    });

    let rawResult;
    try {
      rawResult = await runEval(source);
    } catch (error) {
      // Node's REPL tries wrapping `{ ... }` in parens as an object literal before
      // block-statement parsing, which fails with a parse-time SyntaxError when the
      // block contains statements or top-level `await`. Retry with a leading `;`
      // so `{ ... }` is parsed strictly as a block statement (zero code ran before).
      const trimmed = source.trim();
      const isSyntaxError = error instanceof SyntaxError || error?.name === 'SyntaxError';
      if (isSyntaxError && trimmed.startsWith('{') && trimmed.endsWith('}')) {
        rawResult = await runEval(`;\n${source}`);
      } else {
        throw error;
      }
    }

    if (typeof this.shouldSuppressResult === 'function' && this.shouldSuppressResult(rawResult)) {
      return { hasValue: false, value: null };
    }

    return serializeEvalValue(rawResult, { onImplicitImage: this.onImplicitImage });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.server?.close();
    } catch {}
    this.server = null;
    this.context = null;
  }
}
