// The Help page: the user guide (help/guide.md) with a search box, a contents list and a
// "Download PDF" button. The guide is fetched from the site, so editing help/guide.md updates
// this page, the PDF download and the PDF saved in the project (npm run guide:pdf) together.

import { parseGuide, searchGuide, searchTerms, stem } from "./guide_doc.js";
import { buildGuidePdf } from "./guide_pdf.js";

const GUIDE_URL = "help/guide.md";

function h(tag, attrs, children) {
  const node = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (k === "text") node.textContent = v;
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v);
  });
  (children || []).forEach((c) => node.append(c));
  return node;
}

function inline(runs) {
  return runs.map((r) => (r.code ? h("code", { text: r.text }) : r.bold ? h("b", { text: r.text }) : document.createTextNode(r.text)));
}

function renderBlocks(blocks) {
  return blocks.map((b) => {
    if (b.type === "p") return h("p", {}, inline(b.runs));
    if (b.type === "tip") return h("div", { class: "help-tip" }, inline(b.runs));
    return h(b.type, {}, b.items.map((item) => h("li", {}, [
      ...inline(item.runs),
      ...(item.sub.length ? [h("ul", {}, item.sub.map((s) => h("li", {}, inline(s))))] : []),
    ])));
  });
}

function renderTopic(chapter, topic, showChapter) {
  return h("article", { class: "help-topic", id: topic.id }, [
    showChapter ? h("div", { class: "help-topic-chapter", text: chapter.title }) : "",
    h("h3", { text: topic.title }),
    ...renderBlocks(topic.blocks),
  ]);
}

/** Wraps every match of the search words in <mark> (text only; never touches the markup). */
function highlight(root, query) {
  // Any form of each word: "give" also marks "giving" and "given".
  const words = [...new Set(searchTerms(query).flat().map(stem))].filter((w) => w.length > 1)
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return;
  const re = new RegExp(`\\b(?:${words.join("|")})[a-z]*`, "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((node) => {
    const text = node.nodeValue;
    re.lastIndex = 0;
    if (!re.test(text)) return;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(text.slice(last, m.index));
      frag.append(h("mark", { text: m[0] }));
      last = re.lastIndex;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  });
}

export function initHelpPage() {
  const root = document.getElementById("helpRoot");
  const tabBtn = document.querySelector('.tab-btn[data-group="help"]');
  if (!root) return;

  let markdown = "";
  let guide = null;

  const search = h("input", { type: "search", id: "helpSearch", class: "help-search", placeholder: "Search the guide: e.g. give rewards, import MyStudio, certificate…", "aria-label": "Search the guide", autocomplete: "off" });
  const pdfBtn = h("button", { type: "button", class: "btn-secondary", id: "helpPdfBtn", text: "Download PDF" });
  const status = h("div", { class: "help-status muted", role: "status", "aria-live": "polite" });
  const toc = h("nav", { class: "help-toc", "aria-label": "Guide contents" });
  const content = h("div", { class: "help-content" });
  root.replaceChildren(
    h("div", { class: "panel-header help-header" }, [search, h("div", { class: "spacer" }), pdfBtn]),
    status,
    h("div", { class: "help-layout" }, [toc, content]),
  );

  function renderToc() {
    toc.replaceChildren(...guide.chapters.map((ch) => h("div", { class: "help-toc-chapter" }, [
      h("a", { href: "#" + ch.id, "data-target": ch.id, class: "help-toc-head", text: ch.title }),
      ...ch.topics.map((t) => h("a", { href: "#" + t.id, "data-target": t.id, text: t.title })),
    ])));
  }

  function renderAll() {
    status.textContent = "";
    content.replaceChildren(
      h("h1", { class: "help-title", text: guide.title }),
      ...renderBlocks(guide.intro),
      ...guide.chapters.map((ch) => h("section", { class: "help-chapter", id: ch.id }, [
        h("h2", { text: ch.title }),
        ...ch.topics.map((t) => renderTopic(ch, t, false)),
      ])),
    );
  }

  function run() {
    if (!guide) return;
    const query = search.value.trim();
    if (!query || !searchTerms(query).length) { renderAll(); return; }
    const hits = searchGuide(guide, query);
    if (!hits.length) {
      status.textContent = "";
      content.replaceChildren(h("div", { class: "empty-state help-empty" }, [
        h("p", { text: `Nothing in the guide matches "${query}".` }),
        h("p", { class: "muted", text: "Try fewer words, or other words for the same thing (for example \"remove\" instead of \"get rid of\")." }),
      ]));
      return;
    }
    status.textContent = `${hits.length} topic${hits.length === 1 ? "" : "s"} found for "${query}". Press Esc to see the whole guide.`;
    content.replaceChildren(...hits.map((hit) => renderTopic(hit.chapter, hit.topic, true)));
    highlight(content, query);
  }

  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { search.value = ""; run(); }
  });

  // Contents links: clear any search, then scroll to the topic (the page itself scrolls, not the URL).
  toc.addEventListener("click", (e) => {
    const link = e.target.closest("a[data-target]");
    if (!link) return;
    e.preventDefault();
    if (search.value) { search.value = ""; run(); }
    const target = document.getElementById(link.dataset.target);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      target.classList.add("help-flash");
      setTimeout(() => target.classList.remove("help-flash"), 1600);
    }
  });

  pdfBtn.addEventListener("click", async () => {
    if (!markdown) return;
    pdfBtn.disabled = true;
    const label = pdfBtn.textContent;
    pdfBtn.textContent = "Making PDF…";
    try {
      const bytes = await buildGuidePdf(markdown, { PDFLib: window.PDFLib });
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const a = h("a", { href: url, download: "Ninja-Program-Guide.pdf" });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      status.textContent = "Could not make the PDF: " + (error && error.message ? error.message : error);
    } finally {
      pdfBtn.disabled = false;
      pdfBtn.textContent = label;
    }
  });

  async function load() {
    content.replaceChildren(h("p", { class: "muted", text: "Loading the guide…" }));
    try {
      const response = await fetch(GUIDE_URL, { cache: "no-cache" });
      if (!response.ok) throw new Error(`the guide file could not be loaded (${response.status})`);
      markdown = await response.text();
      guide = parseGuide(markdown);
      renderToc();
      run();
    } catch (error) {
      content.replaceChildren(h("div", { class: "banner error show", text: "Help isn't available right now: " + error.message }));
    }
  }

  // Load the guide the first time Help is opened, and put the cursor in the search box.
  if (tabBtn) tabBtn.addEventListener("click", () => {
    if (!guide) load();
    setTimeout(() => search.focus(), 0);
  });
}
