/**
 * Lightweight, zero-dependency IDE syntax highlighter for live streaming code blocks.
 * Produces line-grouped tokens for Java, JS/TS, Python, C/C++, C#, Go, Rust, SQL,
 * Bash/Shell, JSON, HTML/XML, CSS, YAML, Kotlin, and Swift.
 */

const LANGUAGE_LABELS = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  java: 'Java',
  py: 'Python',
  python: 'Python',
  cpp: 'C++',
  cc: 'C++',
  cxx: 'C++',
  c: 'C',
  cs: 'C#',
  csharp: 'C#',
  go: 'Go',
  golang: 'Go',
  rs: 'Rust',
  rust: 'Rust',
  sql: 'SQL',
  mysql: 'SQL',
  postgres: 'SQL',
  postgresql: 'SQL',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Zsh',
  json: 'JSON',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  yaml: 'YAML',
  yml: 'YAML',
  kt: 'Kotlin',
  kotlin: 'Kotlin',
  swift: 'Swift',
  dockerfile: 'Dockerfile',
  docker: 'Dockerfile',
  text: 'Code',
  plaintext: 'Code',
};

const CORE_KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const',
  'continue', 'debugger', 'default', 'defer', 'del', 'delete', 'do', 'elif', 'else',
  'enum', 'except', 'export', 'extends', 'extern', 'final', 'finally', 'fn', 'for',
  'from', 'func', 'function', 'global', 'go', 'goto', 'if', 'impl', 'implements',
  'import', 'in', 'instanceof', 'interface', 'is', 'lambda', 'let', 'loop', 'match',
  'mod', 'module', 'mut', 'namespace', 'native', 'new', 'nonlocal', 'not', 'of',
  'operator', 'or', 'and', 'override', 'package', 'pass', 'private', 'protected',
  'pub', 'public', 'raise', 'range', 'readonly', 'record', 'ref', 'return', 'sealed',
  'select', 'sizeof', 'static', 'struct', 'switch', 'synchronized', 'template',
  'throw', 'throws', 'trait', 'try', 'type', 'typedef', 'typeof', 'union', 'unsafe',
  'use', 'using', 'val', 'var', 'virtual', 'volatile', 'where', 'while', 'with', 'yield',
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'full', 'outer', 'on',
  'group', 'by', 'order', 'having', 'limit', 'offset', 'insert', 'into', 'values',
  'update', 'set', 'delete', 'create', 'alter', 'drop', 'table', 'index', 'view',
  'database', 'schema', 'primary', 'foreign', 'key', 'references', 'constraint',
  'not', 'null', 'and', 'or', 'in', 'exists', 'between', 'like', 'ilike', 'distinct',
  'as', 'union', 'all', 'case', 'when', 'then', 'else', 'end', 'with', 'over',
  'partition', 'asc', 'desc', 'count', 'sum', 'avg', 'min', 'max', 'coalesce',
  'begin', 'commit', 'rollback', 'transaction', 'explain', 'analyze',
]);

const BASH_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac',
  'function', 'in', 'export', 'local', 'return', 'exit', 'echo', 'cd', 'ls', 'grep',
  'awk', 'sed', 'curl', 'git', 'docker', 'kubectl', 'npm', 'npx', 'node', 'python',
  'python3', 'java', 'mvn', 'gradle', 'sudo', 'chmod', 'chown', 'rm', 'cp', 'mv',
  'mkdir', 'cat', 'find', 'xargs', 'pipefail', 'set',
]);

const BOOLEANS_AND_LITERALS = new Set([
  'true', 'false', 'null', 'nil', 'none', 'undefined', 'nan', 'infinity',
  'this', 'super', 'self', 'cls', 'True', 'False', 'None',
]);

const PRIMITIVE_TYPES = new Set([
  'void', 'int', 'long', 'short', 'byte', 'float', 'double', 'char', 'boolean',
  'bool', 'string', 'number', 'any', 'unknown', 'never', 'object', 'symbol',
  'bigint', 'usize', 'isize', 'u8', 'u16', 'u32', 'u64', 'i8', 'i16', 'i32', 'i64',
  'f32', 'f64', 'str', 'varchar', 'integer', 'timestamp', 'decimal', 'text',
  'auto', 'size_t', 'uint32_t', 'uint64_t', 'int32_t', 'int64_t',
]);

export function normalizeLanguage(rawLang = '') {
  const clean = String(rawLang || '').trim().toLowerCase();
  return clean || 'text';
}

export function getLanguageDisplayLabel(rawLang = '') {
  const norm = normalizeLanguage(rawLang);
  return LANGUAGE_LABELS[norm] || norm.toUpperCase();
}

function getLanguageFamily(lang) {
  const norm = normalizeLanguage(lang);
  if (['sql', 'mysql', 'postgres', 'postgresql'].includes(norm)) return 'sql';
  if (['py', 'python', 'bash', 'sh', 'shell', 'zsh', 'yaml', 'yml', 'dockerfile', 'docker'].includes(norm)) {
    return norm === 'py' || norm === 'python' ? 'python' : 'shell';
  }
  if (norm === 'json') return 'json';
  if (['html', 'xml'].includes(norm)) return 'markup';
  if (['css', 'scss'].includes(norm)) return 'css';
  return 'c-like';
}

function tokenizeLine(line, family, state) {
  const tokens = [];
  let i = 0;
  const n = line.length;

  const push = (type, value) => {
    if (!value) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) {
      prev.value += value;
    } else {
      tokens.push({ type, value });
    }
  };

  while (i < n) {
    // Continue multiline block comment (/* ... */ or <!-- ... -->)
    if (state.inBlockComment) {
      const endDelim = family === 'markup' ? '-->' : '*/';
      const endIdx = line.indexOf(endDelim, i);
      if (endIdx === -1) {
        push('comment', line.slice(i));
        return tokens;
      }
      push('comment', line.slice(i, endIdx + endDelim.length));
      i = endIdx + endDelim.length;
      state.inBlockComment = false;
      continue;
    }

    // Continue Python triple-quoted string
    if (state.inTripleQuote) {
      const delim = state.inTripleQuote;
      const endIdx = line.indexOf(delim, i);
      if (endIdx === -1) {
        push('string', line.slice(i));
        return tokens;
      }
      push('string', line.slice(i, endIdx + 3));
      i = endIdx + 3;
      state.inTripleQuote = null;
      continue;
    }

    const ch = line[i];
    const next = line[i + 1] || '';

    // Whitespace
    if (ch === ' ' || ch === '\t') {
      let j = i + 1;
      while (j < n && (line[j] === ' ' || line[j] === '\t')) j++;
      push('plain', line.slice(i, j));
      i = j;
      continue;
    }

    // Comments
    if (family === 'markup' && line.startsWith('<!--', i)) {
      const endIdx = line.indexOf('-->', i + 4);
      if (endIdx === -1) {
        state.inBlockComment = true;
        push('comment', line.slice(i));
        return tokens;
      }
      push('comment', line.slice(i, endIdx + 3));
      i = endIdx + 3;
      continue;
    }

    if ((family === 'c-like' || family === 'css' || family === 'sql') && ch === '/' && next === '*') {
      const endIdx = line.indexOf('*/', i + 2);
      if (endIdx === -1) {
        state.inBlockComment = true;
        push('comment', line.slice(i));
        return tokens;
      }
      push('comment', line.slice(i, endIdx + 2));
      i = endIdx + 2;
      continue;
    }

    if (family === 'c-like' && ch === '/' && next === '/') {
      push('comment', line.slice(i));
      return tokens;
    }

    if (family === 'sql' && ch === '-' && next === '-') {
      push('comment', line.slice(i));
      return tokens;
    }

    if ((family === 'python' || family === 'shell') && ch === '#') {
      push('comment', line.slice(i));
      return tokens;
    }

    // Python triple-quoted strings
    if (family === 'python' && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
      const delim = line.slice(i, i + 3);
      const endIdx = line.indexOf(delim, i + 3);
      if (endIdx === -1) {
        state.inTripleQuote = delim;
        push('string', line.slice(i));
        return tokens;
      }
      push('string', line.slice(i, endIdx + 3));
      i = endIdx + 3;
      continue;
    }

    // Strings ("...", '...', `...`)
    if (ch === '"' || ch === "'" || (ch === '`' && family !== 'sql')) {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (line[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const strVal = line.slice(i, j);
      // In JSON, quoted keys followed by ':' get property color
      if (family === 'json' && quote === '"') {
        let k = j;
        while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
        push(line[k] === ':' ? 'property' : 'string', strVal);
      } else {
        push('string', strVal);
      }
      i = j;
      continue;
    }

    // HTML / XML tags
    if (family === 'markup' && ch === '<') {
      const tagMatch = /^<\/?[A-Za-z][\w:-]*/.exec(line.slice(i));
      if (tagMatch) {
        push('tag', tagMatch[0]);
        i += tagMatch[0].length;
        continue;
      }
    }

    // Annotations / Decorators (@Override, @Service, @dataclass, @media)
    if (ch === '@' && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < n && /[\w.-]/.test(line[j])) j++;
      push('annotation', line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers (hex, binary, floats, scientific, BigInt/Long suffix)
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(next))) {
      const numMatch = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[nLfFdDuU]*)/.exec(
        line.slice(i)
      );
      if (numMatch) {
        push('number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[\w$-]/.test(line[j])) {
        if (line[j] === '-' && family !== 'css' && family !== 'markup') break;
        j++;
      }
      const word = line.slice(i, j);
      const lower = word.toLowerCase();

      // Peek ahead for '(' or ':'
      let k = j;
      while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
      const nextNonSpace = line[k] || '';

      if (family === 'css' && nextNonSpace === ':') {
        push('property', word);
      } else if (family === 'sql' && SQL_KEYWORDS.has(lower)) {
        push('keyword', word);
      } else if (family === 'shell' && BASH_KEYWORDS.has(lower)) {
        push('keyword', word);
      } else if (family !== 'json' && CORE_KEYWORDS.has(word)) {
        push('keyword', word);
      } else if (BOOLEANS_AND_LITERALS.has(word) || (family === 'json' && (word === 'true' || word === 'false' || word === 'null'))) {
        push('boolean', word);
      } else if (PRIMITIVE_TYPES.has(word)) {
        push('type', word);
      } else if (nextNonSpace === '(') {
        push('function', word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1 && /[a-z]/.test(word)) {
        push('type', word);
      } else if (family === 'markup' && nextNonSpace === '=') {
        push('property', word);
      } else {
        push('plain', word);
      }
      i = j;
      continue;
    }

    // Operators & punctuation
    if (/[=<>!+\-*/%&|^~?:{}()[\].,;]/.test(ch)) {
      push('operator', ch);
      i++;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}

/**
 * Tokenize a code string into an array of lines, each containing `{ type, value }` tokens.
 */
export function highlightCodeLines(code = '', language = 'text') {
  const family = getLanguageFamily(language);
  const rawLines = String(code || '').replace(/\r\n/g, '\n').split('\n');
  const state = { inBlockComment: false, inTripleQuote: null };
  return rawLines.map((line) => tokenizeLine(line, family, state));
}
