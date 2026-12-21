// Code in a transcript: always monospace, never an accident. Tokens come from lib/highlight; the
// colours come from tokens.css, so the block follows the agent's conversation colour and the scheme.

import { highlight, languageOf } from "../lib/highlight";

export function Code({ text, lang, inline }: { text: string; lang?: string; inline?: boolean }) {
  const language = lang ?? "plain";
  const tokens = highlight(text, language);
  const body = tokens.map((token, index) => (
    <span key={index} className={`tok tok-${token.kind}`}>
      {token.text}
    </span>
  ));
  return inline ? <code className="code-inline">{body}</code> : (
    <pre className="code">
      <code>{body}</code>
    </pre>
  );
}

export { languageOf };
