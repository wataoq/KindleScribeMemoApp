// 読書メモ体系化システム — 閲覧専用サイトのビルドスクリプト。
// books/ concepts/ thinkers/ synthesis/ の markdown を読み込み、site/dist/ に
// 静的 HTML を出力する。書き込みは一切行わない（このシステムの唯一の書き込み
// 経路は .claude/commands/ 配下のコマンド経由の Claude Code）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { marked } from "marked";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(__dirname, "dist");

// GitHub Pages のプロジェクトサイト (https://{user}.github.io/{repo}/) を想定した
// ベースパス。リポジトリ名を変えた場合や独自ドメインで運用する場合は
// SITE_BASE 環境変数で上書きできる。
const BASE = normalizeBase(process.env.SITE_BASE || "/KindleScribeMemoApp/");

marked.use({ gfm: true, breaks: false });

const TYPE_LABEL = { quotes: "引用", thoughts: "自分の考え", questions: "疑問・未消化" };
const TYPE_FILE = { quotes: "quotes.md", thoughts: "thoughts.md", questions: "questions.md" };

function normalizeBase(base) {
  let b = base.trim();
  if (!b.startsWith("/")) b = "/" + b;
  if (!b.endsWith("/")) b = b + "/";
  return b;
}

function href(p) {
  const clean = p.replace(/^\/+/, "");
  return BASE + clean;
}

function readIfExists(p) {
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

function loadFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: raw };
  const data = yaml.load(m[1], { schema: yaml.JSON_SCHEMA }) || {};
  return { data, body: m[2] };
}

function parseMetaValue(v) {
  const trimmed = v.trim();
  if (trimmed === "[]") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmed;
}

// books/*/{quotes,thoughts,questions}.md を `## [{ID}]` 見出しごとのエントリに分割する。
// 見出し直下の `- key: value` 行はメタ情報として、それ以外は本文(markdown)として扱う。
function parseEntries(content) {
  const headingRe = /^## \[(.+?)\]\s*$/gm;
  const matches = [...content.matchAll(headingRe)];
  const entries = [];
  for (let i = 0; i < matches.length; i++) {
    const id = matches[i][1];
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : content.length;
    const block = content.slice(start, end).replace(/^\r?\n/, "");
    const lines = block.split("\n");
    const meta = {};
    let bodyStartLine = 0;
    for (const line of lines) {
      const metaMatch = line.match(/^-\s*(\w+):\s?(.*)$/);
      if (metaMatch) {
        meta[metaMatch[1]] = parseMetaValue(metaMatch[2]);
        bodyStartLine++;
      } else if (line.trim() === "" && bodyStartLine > 0) {
        bodyStartLine++;
      } else {
        break;
      }
    }
    const body = lines.slice(bodyStartLine).join("\n").trim();
    entries.push({ id, meta, body });
  }
  return entries;
}

function parseBookId(entryId) {
  const m = entryId.match(/^([A-Za-z0-9]+)-([A-Za-z])(\d+)$/);
  if (!m) return null;
  return { bookId: m[1], typeLetter: m[2], seq: m[3] };
}

// ---- 1. books/ を読み込む -------------------------------------------------

const booksDir = path.join(ROOT, "books");
const bookDirNames = fs.existsSync(booksDir)
  ? fs
      .readdirSync(booksDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "_template")
      .map((d) => d.name)
      .sort()
  : [];

const idIndex = new Map(); // entryId -> { book, type, url }
const books = [];

for (const dirName of bookDirNames) {
  const dir = path.join(booksDir, dirName);
  const metaPath = path.join(dir, "meta.yaml");
  let meta = {};
  const metaRaw = readIfExists(metaPath);
  if (metaRaw) {
    try {
      meta = yaml.load(metaRaw, { schema: yaml.JSON_SCHEMA }) || {};
    } catch (e) {
      console.warn(`[warn] failed to parse ${metaPath}: ${e.message}`);
    }
  }

  const sections = {};
  for (const type of Object.keys(TYPE_FILE)) {
    const raw = readIfExists(path.join(dir, TYPE_FILE[type]));
    sections[type] = raw ? parseEntries(raw) : [];
  }

  const book = {
    dirName,
    slug: dirName,
    meta,
    sections,
    url: href(`/books/${dirName}/`),
  };
  books.push(book);

  for (const [type, entries] of Object.entries(sections)) {
    for (const e of entries) {
      idIndex.set(e.id, { book, type, url: `${book.url}#${e.id}` });
    }
  }
}

// ---- 2. concepts/ thinkers/ synthesis/ を読み込む -------------------------

function loadCollection(dirRelPath, { excludeFiles = [] } = {}) {
  const dir = path.join(ROOT, dirRelPath);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !excludeFiles.includes(f))
    .sort()
    .map((f) => {
      const raw = fs.readFileSync(path.join(dir, f), "utf8");
      const { data, body } = loadFrontmatter(raw);
      return { file: f, data, body };
    });
}

const concepts = loadCollection("concepts", { excludeFiles: ["_vocabulary.md"] }).map((c) => {
  const slug = c.data.slug || c.file.replace(/\.md$/, "");
  return { ...c, slug, url: href(`/concepts/${slug}/`) };
});

const thinkers = loadCollection("thinkers").map((t) => {
  const slug = t.file.replace(/\.md$/, "");
  return { ...t, slug, url: href(`/thinkers/${slug}/`) };
});

const synthesis = loadCollection("synthesis")
  .map((s) => {
    const slug = s.data.month || s.file.replace(/\.md$/, "");
    return { ...s, slug, url: href(`/synthesis/${slug}/`) };
  })
  .sort((a, b) => (a.slug < b.slug ? 1 : -1)); // 新しい月を先頭に

// concepts/thinkers/synthesis の本文は書式上 `[{ID}](相対パス)` の形で books/
// への参照を含みうる。相対パスは元 markdown の位置に依存するため信用せず、
// リンクテキストが既知の見出しIDと一致する場合はサイト内リンクへ張り替える。
function resolveIdLinks(md) {
  return md.replace(/\[([A-Za-z0-9]+-[A-Za-z]\d+)\]\([^)]*\)/g, (whole, id) => {
    const target = idIndex.get(id);
    return target ? `[${id}](${target.url})` : whole;
  });
}

function renderBody(md) {
  return marked.parse(resolveIdLinks(md || ""));
}

// concept の slug -> concept ページのURL（タグ表示用）
const conceptBySlug = new Map(concepts.map((c) => [c.slug, c]));

// ---- 3. HTML 出力 ----------------------------------------------------------

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function tagChips(tags) {
  if (!tags || tags.length === 0) return "";
  return `<span class="chips">${tags
    .map((t) => {
      const concept = conceptBySlug.get(t);
      return concept
        ? `<a class="chip" href="${concept.url}">${escapeHtml(t)}</a>`
        : `<span class="chip chip-muted">${escapeHtml(t)}</span>`;
    })
    .join("")}</span>`;
}

function layout({ title, active, content, description }) {
  const navItems = [
    ["home", href("/"), "ホーム"],
    ["books", href("/books/"), "本棚"],
    ["concepts", href("/concepts/"), "概念"],
    ["thinkers", href("/thinkers/"), "思想家"],
    ["synthesis", href("/synthesis/"), "統合"],
  ];
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — 読書メモ</title>
${description ? `<meta name="description" content="${escapeHtml(description)}">` : ""}
<link rel="stylesheet" href="${href("/styles.css")}">
</head>
<body>
<header class="site-header">
  <a class="brand" href="${href("/")}">読書メモ</a>
  <nav>
    ${navItems
      .map(
        ([key, url, label]) =>
          `<a href="${url}"${key === active ? ' class="active"' : ""}>${label}</a>`
      )
      .join("")}
  </nav>
</header>
<main>
${content}
</main>
<footer class="site-footer">
  <p>このサイトは <code>books/</code> <code>concepts/</code> <code>thinkers/</code>
  <code>synthesis/</code> の Markdown から自動生成された閲覧専用サイトです。
  内容の追加・編集は Claude Code の <code>/ingest</code> <code>/index</code>
  <code>/synthesize</code> <code>/revisit</code> コマンド経由で行われます。</p>
</footer>
</body>
</html>
`;
}

function writeHtml(relPath, html) {
  const outPath = path.join(OUT, relPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html);
}

function emptyState(message) {
  return `<p class="empty-state">${escapeHtml(message)}</p>`;
}

// ---- ホーム -----------------------------------------------------------

function buildHome() {
  const totalEntries = books.reduce(
    (sum, b) => sum + Object.values(b.sections).reduce((s, arr) => s + arr.length, 0),
    0
  );

  let content = `<h1>読書メモ</h1>
<p class="lede">Kindle Scribe で取った読書メモを構造化・統合していく記録です。</p>`;

  if (books.length === 0) {
    content += emptyState(
      "まだ読書メモがありません。Kindle Scribe のハイライト・メモを Claude Code に貼り付けて /ingest を実行すると、ここに表示されます。"
    );
  } else {
    content += `<div class="stat-row">
      <div class="stat"><strong>${books.length}</strong><span>冊</span></div>
      <div class="stat"><strong>${totalEntries}</strong><span>メモ</span></div>
      <div class="stat"><strong>${concepts.length}</strong><span>概念</span></div>
      <div class="stat"><strong>${thinkers.length}</strong><span>思想家</span></div>
    </div>`;

    content += `<h2>本棚</h2><ul class="card-list">`;
    for (const b of books.slice(0, 8)) {
      content += bookCardHtml(b);
    }
    content += `</ul><p><a href="${href("/books/")}">すべての本を見る →</a></p>`;
  }

  if (synthesis.length > 0) {
    const latest = synthesis[0];
    content += `<h2>最新の統合ドキュメント</h2>
    <p><a href="${latest.url}">${escapeHtml(latest.slug)} の統合を読む →</a></p>`;
  }

  writeHtml("index.html", layout({ title: "ホーム", active: "home", content }));
}

function bookCardHtml(b) {
  const title = b.meta.title || b.dirName;
  const author = b.meta.author ? `${escapeHtml(b.meta.author)}` : "";
  const status = b.meta.status ? `<span class="badge">${escapeHtml(b.meta.status)}</span>` : "";
  const count = Object.values(b.sections).reduce((s, arr) => s + arr.length, 0);
  return `<li class="card">
    <a href="${b.url}"><strong>${escapeHtml(title)}</strong></a>
    ${status}
    <div class="meta-line">${author}${author ? " ・ " : ""}${count}件のメモ</div>
    ${tagChips(b.meta.tags)}
  </li>`;
}

// ---- 本棚 -------------------------------------------------------------

function buildBooks() {
  let content = `<h1>本棚</h1>`;
  if (books.length === 0) {
    content += emptyState("まだ本が登録されていません。");
  } else {
    content += `<ul class="card-list">${books.map(bookCardHtml).join("")}</ul>`;
  }
  writeHtml("books/index.html", layout({ title: "本棚", active: "books", content }));

  for (const b of books) {
    writeHtml(`books/${b.dirName}/index.html`, layout({
      title: b.meta.title || b.dirName,
      active: "books",
      content: bookPageHtml(b),
    }));
  }
}

function bookPageHtml(b) {
  const title = b.meta.title || b.dirName;
  let html = `<p><a href="${href("/books/")}">← 本棚に戻る</a></p>
  <h1>${escapeHtml(title)}</h1>
  <p class="meta-line">
    ${b.meta.author ? `著者: ${escapeHtml(b.meta.author)}` : ""}
    ${b.meta.year ? ` ・ ${escapeHtml(b.meta.year)}` : ""}
    ${b.meta.status ? ` ・ <span class="badge">${escapeHtml(b.meta.status)}</span>` : ""}
  </p>
  ${tagChips(b.meta.tags)}`;

  for (const type of Object.keys(TYPE_FILE)) {
    const entries = b.sections[type];
    html += `<h2>${TYPE_LABEL[type]}</h2>`;
    if (entries.length === 0) {
      html += emptyState("まだありません。");
      continue;
    }
    html += entries.map((e) => entryHtml(e)).join("");
  }
  return html;
}

function entryHtml(e) {
  const dateStr = e.meta.date ? escapeHtml(e.meta.date) : "";
  const statusStr = e.meta.status ? `<span class="badge">${escapeHtml(e.meta.status)}</span>` : "";
  return `<article class="entry" id="${escapeHtml(e.id)}">
    <div class="entry-head">
      <a class="entry-id" href="#${escapeHtml(e.id)}">[${escapeHtml(e.id)}]</a>
      <span class="meta-line">${dateStr}</span>
      ${statusStr}
    </div>
    ${tagChips(e.meta.tags)}
    <div class="entry-body">${renderBody(e.body)}</div>
  </article>`;
}

// ---- 概念 -------------------------------------------------------------

function buildConcepts() {
  let content = `<h1>概念</h1>`;
  if (concepts.length === 0) {
    content += emptyState(
      "まだ概念ファイルがありません。/index を実行すると、3件以上言及のあった概念がここに現れます。"
    );
  } else {
    content += `<ul class="card-list">${concepts
      .map(
        (c) =>
          `<li class="card"><a href="${c.url}"><strong>${escapeHtml(
            c.data.tags ? c.data.tags.join(" / ") : c.slug
          )}</strong></a></li>`
      )
      .join("")}</ul>`;
  }
  writeHtml("concepts/index.html", layout({ title: "概念", active: "concepts", content }));

  for (const c of concepts) {
    const title = c.data.tags ? c.data.tags.join(" / ") : c.slug;
    const html = `<p><a href="${href("/concepts/")}">← 概念一覧に戻る</a></p>
    <h1>${escapeHtml(title)}</h1>
    ${c.data.updated ? `<p class="meta-line">最終更新: ${escapeHtml(c.data.updated)}</p>` : ""}
    <div class="prose">${renderBody(c.body)}</div>`;
    writeHtml(`concepts/${c.slug}/index.html`, layout({ title, active: "concepts", content: html }));
  }
}

// ---- 思想家 -----------------------------------------------------------

function buildThinkers() {
  let content = `<h1>思想家</h1>`;
  if (thinkers.length === 0) {
    content += emptyState("まだ思想家ファイルがありません。");
  } else {
    content += `<ul class="card-list">${thinkers
      .map(
        (t) =>
          `<li class="card"><a href="${t.url}"><strong>${escapeHtml(
            t.data.name || t.slug
          )}</strong></a></li>`
      )
      .join("")}</ul>`;
  }
  writeHtml("thinkers/index.html", layout({ title: "思想家", active: "thinkers", content }));

  for (const t of thinkers) {
    const title = t.data.name || t.slug;
    const html = `<p><a href="${href("/thinkers/")}">← 思想家一覧に戻る</a></p>
    <h1>${escapeHtml(title)}</h1>
    ${t.data.updated ? `<p class="meta-line">最終更新: ${escapeHtml(t.data.updated)}</p>` : ""}
    <div class="prose">${renderBody(t.body)}</div>`;
    writeHtml(`thinkers/${t.slug}/index.html`, layout({ title, active: "thinkers", content: html }));
  }
}

// ---- 統合 -------------------------------------------------------------

function buildSynthesis() {
  let content = `<h1>統合ドキュメント</h1>`;
  if (synthesis.length === 0) {
    content += emptyState("まだ統合ドキュメントがありません。月1回 /synthesize を実行すると作成されます。");
  } else {
    content += `<ul class="card-list">${synthesis
      .map((s) => `<li class="card"><a href="${s.url}"><strong>${escapeHtml(s.slug)}</strong></a></li>`)
      .join("")}</ul>`;
  }
  writeHtml("synthesis/index.html", layout({ title: "統合", active: "synthesis", content }));

  for (const s of synthesis) {
    const html = `<p><a href="${href("/synthesis/")}">← 統合一覧に戻る</a></p>
    <div class="prose">${renderBody(s.body)}</div>`;
    writeHtml(`synthesis/${s.slug}/index.html`, layout({ title: s.slug, active: "synthesis", content: html }));
  }
}

// ---- 実行 -------------------------------------------------------------

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(__dirname, "styles.css"), path.join(OUT, "styles.css"));
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

buildHome();
buildBooks();
buildConcepts();
buildThinkers();
buildSynthesis();

console.log(
  `[site] built ${books.length} books, ${concepts.length} concepts, ${thinkers.length} thinkers, ${synthesis.length} synthesis docs -> ${OUT}`
);
