// A small, dependency-free tokeniser for the languages a harness actually emits. It is not a parser:
// it colours comments, strings, numbers, flags and keywords, which is all a transcript needs, and it
// never loses a character — the concatenation of the tokens is always the input, so a mis-tokenised
// line degrades to "plain text", never to missing code.

export type CodeKind = "plain" | "comment" | "string" | "number" | "keyword" | "flag";
export interface CodeToken {
  kind: CodeKind;
  text: string;
}

const KEYWORDS: Record<string, string[]> = {
  bash: [
    "if", "then", "else", "elif", "fi", "for", "while", "do", "done", "case", "esac", "function",
    "return", "export", "local", "source", "set", "trap", "sudo", "cd", "echo", "cat", "grep", "awk",
    "sed", "curl", "systemctl", "journalctl", "docker", "git", "ls", "cp", "mv", "rm", "mkdir",
  ],
  python: [
    "def", "class", "return", "import", "from", "as", "if", "elif", "else", "for", "while", "try",
    "except", "finally", "with", "lambda", "yield", "raise", "pass", "break", "continue", "and", "or",
    "not", "in", "is", "None", "True", "False", "async", "await",
  ],
  js: [
    "const", "let", "var", "function", "return", "if", "else", "for", "while", "class", "new", "await",
    "async", "import", "export", "from", "try", "catch", "finally", "throw", "typeof", "instanceof",
    "null", "undefined", "true", "false", "this",
  ],
};

/** bash and python share `#`; js/json use `//` and `/* *\/`. */
const lineComment = (lang: string) =>
  lang === "bash" || lang === "python" || lang === "yaml" ? "#" : "//";

export function languageOf(tool?: string): string {
  const name = (tool ?? "").toLowerCase();
  if (name.includes("bash") || name === "sh" || name.includes("shell") || name.includes("zsh")) return "bash";
  if (name.includes("python")) return "python";
  if (name.includes("node") || name.includes("js") || name.includes("ts")) return "js";
  if (name.includes("json")) return "json";
  return "plain";
}

const isWordChar = (c: string) => /[A-Za-z0-9_$.-]/.test(c);

export function highlight(code: string, lang: string): CodeToken[] {
  const out: CodeToken[] = [];
  const words = KEYWORDS[lang] ?? [];
  const comment = lineComment(lang);
  const push = (kind: CodeKind, text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };

  let i = 0;
  while (i < code.length) {
    const rest = code.slice(i);

    // comment to end of line
    if (rest.startsWith(comment) && !(comment === "//" && rest.startsWith("//") === false)) {
      const end = code.indexOf("\n", i);
      const stop = end === -1 ? code.length : end;
      push("comment", code.slice(i, stop));
      i = stop;
      continue;
    }

    // block comment
    if (lang !== "bash" && lang !== "python" && rest.startsWith("/*")) {
      const end = code.indexOf("*/", i + 2);
      const stop = end === -1 ? code.length : end + 2;
      push("comment", code.slice(i, stop));
      i = stop;
      continue;
    }

    // string, single, double or backtick, honouring a backslash escape
    if (rest[0] === '"' || rest[0] === "'" || rest[0] === "`") {
      const quote = rest[0];
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === quote) {
          j += 1;
          break;
        }
        if (code[j] === "\n" && quote !== "`") break;
        j += 1;
      }
      push("string", code.slice(i, j));
      i = j;
      continue;
    }

    // a flag: --long or -s, only where it starts a token
    if (rest[0] === "-" && /[A-Za-z-]/.test(rest[1] ?? "") && !isWordChar(code[i - 1] ?? " ")) {
      let j = i + 1;
      while (j < code.length && isWordChar(code[j])) j += 1;
      push("flag", code.slice(i, j));
      i = j;
      continue;
    }

    // number
    if (/[0-9]/.test(rest[0]) && !isWordChar(code[i - 1] ?? " ")) {
      let j = i;
      while (j < code.length && /[0-9a-fA-Fx._]/.test(code[j])) j += 1;
      push("number", code.slice(i, j));
      i = j;
      continue;
    }

    // word: keyword or plain
    if (isWordChar(rest[0])) {
      let j = i;
      while (j < code.length && isWordChar(code[j])) j += 1;
      const word = code.slice(i, j);
      push(words.includes(word) ? "keyword" : "plain", word);
      i = j;
      continue;
    }

    push("plain", rest[0]);
    i += 1;
  }
  return out;
}
