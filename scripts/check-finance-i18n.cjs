#!/usr/bin/env node
/**
 * Arabic / RTL check for the finance screens (COD-23).
 *
 * Scans the page behind every finance route in src/components/AnimatedRoutes.tsx and every
 * component in src/components/accounting, and flags:
 *   - text:  hard-coded JSX text and user-visible attributes (use t() instead)
 *   - class: physical direction classes ml- mr- pl- pr- text-left text-right
 *            (use ms- me- ps- pe- text-start text-end, or an rtl:/ltr: variant)
 *
 * Findings are warnings until a file is translated. Then add its path to
 * scripts/.finance-i18n-done.json: from there on any finding in it fails the check.
 *
 * Usage:
 *   node scripts/check-finance-i18n.cjs             # summary per file; details for done files
 *   node scripts/check-finance-i18n.cjs --details   # every finding
 *   node scripts/check-finance-i18n.cjs --json      # machine readable
 */
const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..");
const ROUTES_FILE = "src/components/AnimatedRoutes.tsx";
const COMPONENTS_DIR = "src/components/accounting";
const DONE_PATH = path.join(__dirname, ".finance-i18n-done.json");

const FINANCE_ROUTE = /^\/(reports|accounting|expenses|finance-dashboard)(\/|$)/;
const TEXT_ATTRIBUTES = new Set(["title", "placeholder", "label", "description", "alt", "aria-label"]);
const PHYSICAL_CLASS = /^!?-?(?:[mp][lr]-(?:\d|px$|auto$|\[)|text-(?:left|right)$)/;
const HAS_LETTERS = /\p{L}/u;

/** Physical direction classes in a class string. rtl:/ltr: variants are deliberate. */
function physicalClasses(text) {
  return text.split(/\s+/).filter((token) => {
    const variants = token.split(":");
    const utility = variants.pop();
    return PHYSICAL_CLASS.test(utility) && !variants.includes("rtl") && !variants.includes("ltr");
  });
}

/** String literals an expression can render: "a", `a`, c ? "a" : "b", x && "a", x ?? "a". */
function renderedStrings(node) {
  if (!node) return [];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node];
  if (ts.isTemplateExpression(node)) {
    return [node.head, ...node.templateSpans.map((s) => s.literal)].filter((n) => HAS_LETTERS.test(n.text)).slice(0, 1);
  }
  if (ts.isParenthesizedExpression(node)) return renderedStrings(node.expression);
  if (ts.isConditionalExpression(node)) return [...renderedStrings(node.whenTrue), ...renderedStrings(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return renderedStrings(node.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [...renderedStrings(node.left), ...renderedStrings(node.right)];
    }
  }
  return [];
}

function checkSource(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const findings = [];
  const add = (kind, node, text) => {
    const pos = ts.isJsxText(node) ? node.getFullStart() + (node.text.length - node.text.trimStart().length) : node.getStart(sf);
    findings.push({ kind, line: sf.getLineAndCharacterOfPosition(pos).line + 1, text: text.trim().replace(/\s+/g, " ").slice(0, 80) });
  };
  const addText = (node, text) => {
    // HTML entities such as &nbsp; are not words.
    if (HAS_LETTERS.test(text.replace(/&#?\w+;/g, ""))) add("text", node, text);
  };

  const visit = (node) => {
    if (ts.isJsxText(node)) addText(node, node.text);
    if (ts.isJsxExpression(node)) {
      const attribute = ts.isJsxAttribute(node.parent) ? node.parent.name.getText(sf) : null;
      if (!attribute || TEXT_ATTRIBUTES.has(attribute)) renderedStrings(node.expression).forEach((n) => addText(n, n.text));
    }
    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer) && TEXT_ATTRIBUTES.has(node.name.getText(sf))) {
      addText(node.initializer, node.initializer.text);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      physicalClasses(node.text).forEach((cls) => add("class", node, cls));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

/** Page files behind the finance routes, read from the route table. */
function financePages(routesSource) {
  const imports = new Map();
  for (const m of routesSource.matchAll(/const (\w+) = lazy\(\s*\(\) =>\s*import\("@\/([^"]+)"\)/g)) imports.set(m[1], m[2]);
  for (const m of routesSource.matchAll(/import (\w+) from "@\/(pages\/[^"]+)"/g)) imports.set(m[1], m[2]);
  const pages = new Set();
  for (const m of routesSource.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*<TenantRoute\s+Component=\{(\w+)\}/g)) {
    if (FINANCE_ROUTE.test(m[1]) && imports.has(m[2])) pages.add(`src/${imports.get(m[2])}.tsx`);
  }
  return [...pages];
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") walk(rel, out);
    } else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test.")) out.push(rel);
  }
  return out;
}

function financeFiles() {
  const pages = financePages(fs.readFileSync(path.join(ROOT, ROUTES_FILE), "utf8"));
  return [...new Set([...pages, ...walk(COMPONENTS_DIR)])].sort();
}

function run() {
  const done = new Set(JSON.parse(fs.readFileSync(DONE_PATH, "utf8")));
  const files = financeFiles();
  const results = files.map((file) => ({
    file,
    done: done.has(file),
    findings: checkSource(fs.readFileSync(path.join(ROOT, file), "utf8"), file),
  }));
  return { results, stale: [...done].filter((file) => !files.includes(file)) };
}

function main(argv) {
  const { results, stale } = run();
  const failed = results.filter((r) => r.done && r.findings.length > 0);
  const ok = failed.length === 0 && stale.length === 0;

  if (argv.includes("--json")) {
    console.log(JSON.stringify({ results, stale }, null, 2));
    return ok ? 0 : 1;
  }

  const count = (r, kind) => r.findings.filter((f) => f.kind === kind).length;
  const pending = results.filter((r) => !r.done && r.findings.length > 0).sort((a, b) => b.findings.length - a.findings.length);
  if (pending.length > 0) {
    console.log(`⚠ ${pending.length} of ${results.length} finance files are not ready for Arabic yet:`);
    for (const r of pending) {
      console.log(`  ${r.file}: ${count(r, "text")} hard-coded text, ${count(r, "class")} physical classes`);
      if (argv.includes("--details")) r.findings.forEach((f) => console.log(`    ${r.file}:${f.line} [${f.kind}] ${f.text}`));
    }
  }
  const ready = results.filter((r) => !r.done && r.findings.length === 0);
  if (ready.length > 0) {
    console.log("ℹ No findings, not enforced. If no L() pairs or label maps are left, add to scripts/.finance-i18n-done.json:");
    ready.forEach((r) => console.log(`  ${r.file}`));
  }
  for (const r of failed) r.findings.forEach((f) => console.error(`✗ ${r.file}:${f.line} [${f.kind}] ${f.text}`));
  for (const file of stale) console.error(`✗ ${file} is in .finance-i18n-done.json but is not a finance file (moved or deleted?)`);
  if (ok) console.log(`✓ ${results.filter((r) => r.done).length} translated files are clean.`);
  return ok ? 0 : 1;
}

module.exports = { checkSource, financeFiles, financePages, physicalClasses };

if (require.main === module) process.exit(main(process.argv.slice(2)));
