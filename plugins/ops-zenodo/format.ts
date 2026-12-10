/**
 * Pure LaTeX-to-Unicode/HTML sanitizer for Zenodo titles and descriptions.
 * Ensures Zenodo abstracts never display raw ASCII LaTeX macros or math delimiters.
 */

const LATEX_SYMBOL_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\iff(?![A-Za-z])/g, "\u21d4"],
  [/\\implies(?![A-Za-z])/g, "\u21d2"],
  [/\\rightarrow(?![A-Za-z])|\\to(?![A-Za-z])/g, "\u2192"],
  [/\\leftarrow(?![A-Za-z])/g, "\u2190"],
  [/\\times(?![A-Za-z])/g, "\u00d7"],
  [/\\cdot(?![A-Za-z])/g, "\u00b7"],
  [/\\pm(?![A-Za-z])/g, "\u00b1"],
  [/\\mp(?![A-Za-z])/g, "\u2213"],
  [/\\leq?(?![A-Za-z])/g, "\u2264"],
  [/\\geq?(?![A-Za-z])/g, "\u2265"],
  [/\\neq?(?![A-Za-z])/g, "\u2260"],
  [/\\equiv(?![A-Za-z])/g, "\u2261"],
  [/\\approx(?![A-Za-z])/g, "\u2248"],
  [/\\sim(?![A-Za-z])/g, "\u223c"],
  [/\\propto(?![A-Za-z])/g, "\u221d"],
  [/\\succ(?![A-Za-z])/g, "\u227b"],
  [/\\prec(?![A-Za-z])/g, "\u227a"],
  [/\\infty(?![A-Za-z])/g, "\u221e"],
  [/\\partial(?![A-Za-z])/g, "\u2202"],
  [/\\nabla(?![A-Za-z])/g, "\u2207"],
  [/\\sum(?![A-Za-z])/g, "\u2211"],
  [/\\int(?![A-Za-z])/g, "\u222b"],
  [/\\top(?![A-Za-z])/g, "\u22a4"],
  [/\\alpha(?![A-Za-z])/g, "\u03b1"],
  [/\\beta(?![A-Za-z])/g, "\u03b2"],
  [/\\gamma(?![A-Za-z])/g, "\u03b3"],
  [/\\Gamma(?![A-Za-z])/g, "\u0393"],
  [/\\delta(?![A-Za-z])/g, "\u03b4"],
  [/\\Delta(?![A-Za-z])/g, "\u0394"],
  [/\\varepsilon(?![A-Za-z])|\\epsilon(?![A-Za-z])/g, "\u03b5"],
  [/\\zeta(?![A-Za-z])/g, "\u03b6"],
  [/\\eta(?![A-Za-z])/g, "\u03b7"],
  [/\\theta(?![A-Za-z])/g, "\u03b8"],
  [/\\Theta(?![A-Za-z])/g, "\u0398"],
  [/\\kappa(?![A-Za-z])/g, "\u03ba"],
  [/\\lambda(?![A-Za-z])/g, "\u03bb"],
  [/\\Lambda(?![A-Za-z])/g, "\u039b"],
  [/\\mu(?![A-Za-z])/g, "\u03bc"],
  [/\\nu(?![A-Za-z])/g, "\u03bd"],
  [/\\xi(?![A-Za-z])/g, "\u03be"],
  [/\\pi(?![A-Za-z])/g, "\u03c0"],
  [/\\Pi(?![A-Za-z])/g, "\u03a0"],
  [/\\rho(?![A-Za-z])/g, "\u03c1"],
  [/\\sigma(?![A-Za-z])/g, "\u03c3"],
  [/\\Sigma(?![A-Za-z])/g, "\u03a3"],
  [/\\tau(?![A-Za-z])/g, "\u03c4"],
  [/\\varphi(?![A-Za-z])|\\phi(?![A-Za-z])/g, "\u03c6"],
  [/\\Phi(?![A-Za-z])/g, "\u03a6"],
  [/\\chi(?![A-Za-z])/g, "\u03c7"],
  [/\\psi(?![A-Za-z])/g, "\u03c8"],
  [/\\Psi(?![A-Za-z])/g, "\u03a8"],
  [/\\omega(?![A-Za-z])/g, "\u03c9"],
  [/\\Omega(?![A-Za-z])/g, "\u03a9"],
];

const BLACKBOARD_MAP: Readonly<Record<string, string>> = {
  Z: "\u2124",
  R: "\u211d",
  C: "\u2102",
  N: "\u2115",
  Q: "\u211a",
};

const UMLAUT_MAP: Readonly<Record<string, string>> = {
  o: "\u00f6",
  O: "\u00d6",
  u: "\u00fc",
  U: "\u00dc",
  a: "\u00e4",
  A: "\u00c4",
};

const RAW_LATEX_RE =
  /(?:^|[^\\])\$[^$\n]{1,200}\$|\\\(|\\\[|\\(?:emph|textit|textbf|texttt|textrm|mathrm|mathbf|mathit|mathcal|mathbb|operatorname|frac|sqrt|cite|citep|citet|ref|eqref|alpha|beta|gamma|delta|Delta|epsilon|varepsilon|theta|Theta|kappa|lambda|Lambda|mu|nu|pi|rho|sigma|Sigma|tau|phi|varphi|Phi|psi|Psi|omega|Omega|times|cdot|pm|leq?|geq?|neq?|approx|sim|propto|infty|partial|nabla|implies|iff|rightarrow|leftarrow|to)(?![A-Za-z])/;

/** Return true when a Zenodo title or description appears to contain unrendered LaTeX syntax. */
export function hasRawLatex(text: string): boolean {
  return RAW_LATEX_RE.test(text);
}

/** Convert LaTeX text into clean Unicode (for titles) or Zenodo-safe HTML (for descriptions). */
export function cleanLatexText(text: string, options: { html?: boolean } = {}): string {
  if (!text) return "";
  const html = options.html ?? false;
  let s = text;

  // Preserve escaped \$ and URLs before stripping math delimiters or converting underscores.
  const urls: string[] = [];
  s = s.replace(/https?:\/\/[^\s<>")]+/g, (url) => {
    const idx = urls.length;
    urls.push(url);
    return `@@ZENODOURL${idx}@@`;
  });
  s = s.replace(/\\\$/g, "@@ZENODODOLLAR@@");

  // Remove citation/reference and layout-only macros.
  s = s.replace(/\\(?:cite|citep|citet|ref|eqref)\{[^{}]*\}/g, "");
  s = s.replace(/\\(?:noindent|centering|medskip|bigskip|smallskip)\b/g, "");

  // Convert common LaTeX accents.
  s = s
    .replace(/\\v\{r\}/g, "\u0159")
    .replace(/\\v\{R\}/g, "\u0158")
    .replace(/\\'\{?e\}?/g, "\u00e9")
    .replace(/\\`\{?e\}?/g, "\u00e8")
    .replace(/\\"\{?([aouAOU])\}?/g, (_, c: string) => UMLAUT_MAP[c] ?? c)
    .replace(/\\c\{c\}/g, "\u00e7")
    .replace(/\\dot\{([^{}]+)\}/g, "$1\u0307");

  // Convert blackboard bold, fractions, and square roots.
  s = s.replace(/\\mathbb\{([A-Z])\}/g, (_, ch: string) => BLACKBOARD_MAP[ch] ?? ch);
  for (let i = 0; i < 4; i += 1) {
    const next = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, num: string, den: string) => {
      const n = /^[A-Za-z0-9\\]+$/.test(num.trim()) ? num.trim() : `(${num.trim()})`;
      const d = /^[A-Za-z0-9\\]+$/.test(den.trim()) ? den.trim() : `(${den.trim()})`;
      return `${n}/${d}`;
    });
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, "\u221a($1)");

  // Unwrap formatting and math-font macros iteratively from innermost braces outward.
  const unwrapRe =
    /\\(?:text|textrm|textsc|mbox|mathcal|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g;
  const italicRe = /\\(?:emph|textit)\{([^{}]*)\}/g;
  const boldRe = /\\textbf\{([^{}]*)\}/g;
  const codeRe = /\\texttt\{([^{}]*)\}/g;
  for (let i = 0; i < 8; i += 1) {
    let next = s.replace(unwrapRe, "$1");
    next = next.replace(italicRe, html ? "<em>$1</em>" : "$1");
    next = next.replace(boldRe, html ? "<strong>$1</strong>" : "$1");
    next = next.replace(codeRe, html ? "<code>$1</code>" : "$1");
    if (next === s) break;
    s = next;
  }

  for (const [re, replacement] of LATEX_SYMBOL_MAP) {
    s = s.replace(re, replacement);
  }
  s = s.replace(/\\(cos|sin|tan|ln|log|exp)(?![A-Za-z])/g, "$1");

  if (html) {
    s = s
      .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
      .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
      .replace(/(?<=[\w\u0370-\u03ff)\]])_([A-Za-z0-9*\u0370-\u03ff]+)/g, "<sub>$1</sub>")
      .replace(/\^([A-Za-z0-9+\-\u0370-\u03ff\u22a4]+)/g, "<sup>$1</sup>");
  }

  s = s
    .replace(/\\[()[\]]/g, "")
    .replace(/\$/g, "")
    .replaceAll("@@ZENODODOLLAR@@", "$")
    .replace(/\\\\/g, " ")
    .replace(/---/g, "\u2014")
    .replace(/--/g, "\u2013")
    .replace(/~/g, " ")
    .replace(/\\[,;: ]/g, " ")
    .replace(/\\%/g, "%")
    .replace(/\\&/g, "&")
    .replace(/\\_/g, "_")
    .replace(/``|''/g, '"')
    .replace(/@@ZENODOURL(\d+)@@/g, (_, idx: string) => urls[Number(idx)] ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

  return s;
}

/** Sanitize `title` (Unicode) and `description` (Zenodo HTML) on a Zenodo metadata object. */
export function sanitizeZenodoMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...metadata };
  if (typeof next.title === "string") {
    next.title = cleanLatexText(next.title, { html: false }).replace(/\n+/g, " ");
  }
  if (typeof next.description === "string") {
    next.description = cleanLatexText(next.description, { html: true });
  }
  return next;
}
