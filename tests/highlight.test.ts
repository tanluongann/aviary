// The tokeniser must colour code without ever losing a character: a transcript that silently drops a
// line is worse than an uncoloured one.

import { describe, expect, it } from "vitest";
import { highlight, languageOf } from "../src/lib/highlight";

const join = (text: string, lang: string) => highlight(text, lang).map((t) => t.text).join("");

describe("highlight", () => {
  it("never loses a character, whatever it is given", () => {
    const samples = [
      "disk-check /dev/sda1 --json | jq '.warnings'",
      "def f(x):\n    return x + 1  # add one\n",
      "const a = { b: 'c' }; // note\n/* block */",
      'unterminated "string and a \n newline',
      "",
      "#!/usr/bin/env bash\nset -euo pipefail",
    ];
    for (const code of samples) {
      for (const lang of ["bash", "python", "js", "plain"]) {
        expect(join(code, lang)).toBe(code);
      }
    }
  });

  it("colours the parts of a shell command", () => {
    const tokens = highlight("sudo disk-check --json /dev/sda1 # nvme", "bash");
    const kindOf = (text: string) => tokens.find((t) => t.text.includes(text))?.kind;
    expect(kindOf("sudo")).toBe("keyword");
    expect(kindOf("--json")).toBe("flag");
    expect(kindOf("# nvme")).toBe("comment");
  });

  it("knows python keywords, strings and numbers", () => {
    const tokens = highlight('if x == None:\n    print("done", 42)', "python");
    const kinds = tokens.map((t) => `${t.kind}:${t.text}`);
    expect(kinds).toContain("keyword:if");
    expect(kinds).toContain("keyword:None");
    expect(kinds).toContain('string:"done"');
    expect(kinds).toContain("number:42");
  });

  it("does not treat a hyphen inside a word as a flag", () => {
    const tokens = highlight("disk-check", "bash");
    expect(tokens.every((t) => t.kind !== "flag")).toBe(true);
  });

  it("picks a language from the tool name, and falls back to plain", () => {
    expect(languageOf("bash")).toBe("bash");
    expect(languageOf("python3")).toBe("python");
    expect(languageOf("node")).toBe("js");
    expect(languageOf("smartctl")).toBe("plain");
    expect(languageOf(undefined)).toBe("plain");
  });
});
