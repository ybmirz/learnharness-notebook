// Notebook: an Obsidian-style notebook inside LearnHarness.
// - "Notebook" view: note list + search, Markdown editor with live preview,
//   [[wikilinks]] and [[src:Library/File.pdf#p3]] source links, backlinks,
//   version history (git, in The Learning Space) with a timeline and diffs,
//   and an activity heatmap.
// - "Quick note" in sessions: capture a thought (or selected text) while learning.

const ICON_BOOK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>';
const ICON_NOTE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z"/><path d="M15 3v6h6"/><path d="M9 14h6"/><path d="M12 11v6"/></svg>';
const STORE = "notebook:v1";
const SNAPSHOT_IDLE_MS = 90000;

function h(tag, props, ...children) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(props || {})) {
		if (k === "class") el.className = v;
		else if (k === "text") el.textContent = v;
		else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
		else if (v === true) el.setAttribute(k, "");
		else if (v !== false && v != null) el.setAttribute(k, v);
	}
	for (const c of children.flat()) if (c != null && c !== false) el.append(c);
	return el;
}
const svgNS = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...children) {
	const el = document.createElementNS(svgNS, tag);
	for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
	for (const c of children) if (c != null) el.append(c);
	return el;
}
function loadStore() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
function saveStore(v) { try { localStorage.setItem(STORE, JSON.stringify(v)); } catch { /* ignore */ } }
const titleOf = (rel) => rel.split("/").pop().replace(/\.md$/i, "");
const fmtDate = (iso) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

// [[src:path#p3|alias]] and [[Note|alias]] → Markdown links the preview intercepts.
function linkify(text) {
	return text.replace(/\[\[([^\]\n]+)\]\]/g, (_m, inner) => {
		const [target, alias] = inner.split("|");
		const t = target.trim();
		if (t.toLowerCase().startsWith("src:")) {
			const ref = t.slice(4).trim();
			const [file, frag] = ref.split("#");
			const page = frag && /^p(\d+)$/i.test(frag) ? Number(frag.slice(1)) : null;
			const label = (alias || file.split("/").pop()).trim() + (page && !alias ? ` p.${page}` : "");
			return `[📄 ${label.replace(/[[\]]/g, "")}](#lhsrc:${encodeURIComponent(ref)})`;
		}
		return `[${(alias || t).trim().replace(/[[\]]/g, "")}](#lhnote:${encodeURIComponent(t.split("#")[0])})`;
	});
}

// Line diff (LCS) for version comparison; falls back to whole-text for huge inputs.
function lineDiff(a, b) {
	const A = a.split("\n"), B = b.split("\n");
	if (A.length * B.length > 4e6) return [...A.map((t) => ({ op: "-", t })), ...B.map((t) => ({ op: "+", t }))];
	const n = A.length, m = B.length;
	const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
	const out = [];
	let i = 0, j = 0;
	while (i < n && j < m) {
		if (A[i] === B[j]) { out.push({ op: " ", t: A[i] }); i++; j++; }
		else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: "-", t: A[i++] });
		else out.push({ op: "+", t: B[j++] });
	}
	while (i < n) out.push({ op: "-", t: A[i++] });
	while (j < m) out.push({ op: "+", t: B[j++] });
	return out;
}

function openSource(ref) {
	const [rel, frag] = ref.split("#");
	const page = frag && /^p(\d+)$/i.test(frag) ? Number(frag.slice(1)) : undefined;
	window.dispatchEvent(new CustomEvent("learnharness:open-source", { detail: { rel, page } }));
}

export function activate(ctx) {
	let toastEl = null, toastTimer = 0;
	function toast(text, isError) {
		if (!toastEl) { toastEl = h("div", { class: "nb-toast", role: "status" }); document.body.appendChild(toastEl); }
		toastEl.textContent = text;
		toastEl.classList.toggle("nb-error", !!isError);
		toastEl.hidden = false;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => { if (toastEl) toastEl.hidden = true; }, 7000);
	}
	let pendingOpen = null; // note to open when the view mounts

	// ======================= Notebook view =======================
	ctx.registerView({
		id: "notebook",
		name: "Notebook",
		mount(container, signal) {
			const store = loadStore();
			const state = { notes: [], versioned: false, current: null, text: "", mtimeMs: null, dirty: false, mode: store.mode || "split", side: store.side || "links", viewing: null };
			let saveTimer = 0, snapTimer = 0, previewTimer = 0, mdHandle = null;
			const mdController = new AbortController();
			signal.addEventListener("abort", () => mdController.abort());

			// ----- layout -----
			const search = h("input", { class: "nb-input", type: "search", placeholder: "Search notes", "aria-label": "Search notes" });
			const newName = h("input", { class: "nb-input", type: "text", placeholder: "New note (Folder/Name)", "aria-label": "New note name" });
			const list = h("nav", { class: "nb-list", "aria-label": "Notes" });
			const heat = h("div", { class: "nb-heat" });
			const left = h("aside", { class: "nb-left" }, search, h("form", { class: "nb-new", onsubmit: (e) => { e.preventDefault(); createNote(newName.value); } }, newName, h("button", { class: "nb-btn", type: "submit", text: "Create" })), list, heat);

			const titleIn = h("input", { class: "nb-title", type: "text", "aria-label": "Note title" });
			const status = h("span", { class: "nb-status" });
			const modeBtns = ["write", "split", "read"].map((m) => h("button", { class: "nb-btn nb-seg", "data-mode": m, text: m[0].toUpperCase() + m.slice(1), onclick: () => setMode(m) }));
			const citeBtn = h("button", { class: "nb-btn", text: "Cite source", title: "Insert a link to a file in your notes library" });
			const versionBtn = h("button", { class: "nb-btn", text: "Save version", title: "Save a named version of this note (Ctrl+S)" });
			const sideBtns = [["links", "Backlinks"], ["history", "History"]].map(([k, label]) => h("button", { class: "nb-btn nb-seg", "data-side": k, text: label, onclick: () => setSide(k) }));
			const toolbar = h("div", { class: "nb-toolbar" }, titleIn, status, h("div", { class: "nb-group" }, modeBtns), citeBtn, versionBtn, h("div", { class: "nb-group" }, sideBtns));
			const editor = h("textarea", { class: "nb-editor", spellcheck: "true", "aria-label": "Note text", placeholder: "Write in your own words. [[Link a note]] · [[src:Electrodynamics/ED-19.pdf#p3]] cites a source." });
			const preview = h("div", { class: "nb-preview" });
			const compare = h("div", { class: "nb-compare", hidden: true });
			const panes = h("div", { class: "nb-panes" }, editor, preview, compare);
			const banner = h("div", { class: "nb-banner", hidden: true });
			const empty = h("div", { class: "nb-empty" });
			const main = h("section", { class: "nb-main" }, toolbar, banner, panes, empty);
			const side = h("aside", { class: "nb-side" });
			const suggest = h("ul", { class: "nb-suggest", role: "listbox", hidden: true });
			const root = h("div", { class: "nb-root" }, left, main, side, suggest);
			container.append(root);

			// ----- list -----
			async function refreshList() {
				try {
					const r = await ctx.call("list", {});
					state.notes = r.notes; state.versioned = r.versioned;
				} catch (e) { list.replaceChildren(h("p", { class: "nb-muted", text: String(e.message || e) })); return; }
				renderList();
				renderHeat();
			}
			async function renderList() {
				const q = search.value.trim();
				let items = state.notes.map((n) => ({ rel: n.rel, title: n.title, snippet: null }));
				if (q) {
					try { items = (await ctx.call("search", { query: q })).results; } catch { items = []; }
				}
				const groups = new Map();
				for (const n of items) {
					const folder = n.rel.includes("/") ? n.rel.slice(0, n.rel.lastIndexOf("/")) : "";
					if (!groups.has(folder)) groups.set(folder, []);
					groups.get(folder).push(n);
				}
				const nodes = [];
				for (const [folder, notes] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
					if (folder) nodes.push(h("div", { class: "nb-folder", text: folder }));
					for (const n of notes) {
						nodes.push(h("button", { class: "nb-item" + (state.current === n.rel ? " nb-active" : ""), title: n.rel, onclick: () => openNote(n.rel) },
							h("span", { text: n.title }), n.snippet ? h("small", { class: "nb-muted", text: n.snippet }) : null));
					}
				}
				list.replaceChildren(...(nodes.length ? nodes : [h("p", { class: "nb-muted", text: q ? "No matches." : "No notes yet. Create one above, or use Quick note during a session." })]));
			}
			let searchTimer = 0;
			search.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderList, 200); });

			// ----- activity heatmap (versions per day, 26 weeks) -----
			async function renderHeat() {
				if (!state.versioned) { heat.replaceChildren(h("p", { class: "nb-muted", text: "Version history is off: The Learning Space isn't a git repo. Set it up in Harness Sync." })); return; }
				let a; try { a = await ctx.call("activity", {}); } catch { return; }
				const today = new Date(); today.setHours(0, 0, 0, 0);
				const start = new Date(today); start.setDate(start.getDate() - (25 * 7 + today.getDay()));
				const cell = 9, gap = 2, svg = s("svg", { viewBox: `0 0 ${26 * (cell + gap)} ${7 * (cell + gap)}`, class: "nb-heat-svg", role: "img", "aria-label": "Note versions per day, last 26 weeks" });
				const max = Math.max(1, ...Object.values(a.days));
				let total = 0;
				for (let d = new Date(start), i = 0; d <= today; d.setDate(d.getDate() + 1), i++) {
					const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`, n = a.days[key] || 0; total += n;
					const level = n ? Math.ceil((n / max) * 4) : 0;
					svg.append(s("rect", { x: Math.floor(i / 7) * (cell + gap), y: (i % 7) * (cell + gap), width: cell, height: cell, rx: 2, class: "nb-l" + level }, s("title", {}, `${key}: ${n} version${n === 1 ? "" : "s"}`)));
				}
				heat.replaceChildren(h("div", { class: "nb-muted", text: `${total} note versions in 6 months` }), svg);
			}

			// ----- open / save -----
			async function openNote(rel) {
				if (state.current && rel !== state.current) { await flushSave(); snapshot(); }
				let r;
				try { r = await ctx.call("read", { rel }); } catch (e) { toast(String(e.message || e), true); return; }
				Object.assign(state, { current: r.rel, text: r.text, mtimeMs: r.mtimeMs, dirty: false, viewing: null });
				store.last = r.rel; saveStore(store);
				editor.value = r.text;
				titleIn.value = titleOf(r.rel);
				banner.hidden = true;
				showEditor(true);
				renderPreview(true);
				renderList();
				renderSide();
				setStatus(state.versioned ? "" : "Saved");
			}
			function showEditor(on) {
				empty.hidden = on; toolbar.hidden = !on; panes.hidden = !on;
				if (!on) {
					empty.replaceChildren(h("h2", { text: "Notebook" }), h("p", { class: "nb-muted", text: "Your own notes, written while you learn. Notes live in notes/ inside The Learning Space and every saved version is kept." }),
						h("ul", { class: "nb-muted" }, h("li", { text: "[[Note name]] links notes; backlinks show what links here." }), h("li", { text: "[[src:Folder/File.pdf#p3]] links a library source; clicking it opens Notes Reader at that page." }), h("li", { text: "Quick note (Ctrl+Shift+N) in a session captures a thought or the selected text." })));
				}
			}
			function setStatus(t) { status.textContent = t; }
			function scheduleSave() {
				state.dirty = true; setStatus("Editing…");
				clearTimeout(saveTimer); saveTimer = setTimeout(save, 700);
			}
			async function save(force) {
				clearTimeout(saveTimer);
				if (!state.current || (!state.dirty && !force)) return;
				const text = editor.value;
				setStatus("Saving…");
				let r;
				try { r = await ctx.call("write", { rel: state.current, text, baseMtimeMs: force ? null : state.mtimeMs }); }
				catch (e) { setStatus("Not saved"); toast(String(e.message || e), true); return; }
				if (r.conflict) {
					setStatus("Not saved");
					banner.replaceChildren(h("span", { text: "This note changed on disk since you opened it." }),
						h("button", { class: "nb-btn", text: "Reload theirs", onclick: () => openNote(state.current) }),
						h("button", { class: "nb-btn", text: "Keep mine", onclick: () => { banner.hidden = true; save(true); } }));
					banner.hidden = false;
					return;
				}
				state.mtimeMs = r.mtimeMs; state.text = text;
				if (editor.value === text) { state.dirty = false; setStatus("Saved"); }
				clearTimeout(snapTimer); snapTimer = setTimeout(() => snapshot(), SNAPSHOT_IDLE_MS);
			}
			const flushSave = () => (state.dirty ? save() : Promise.resolve());
			async function snapshot(message) {
				clearTimeout(snapTimer);
				if (!state.current || !state.versioned) return;
				try {
					const r = await ctx.call("snapshot", { rel: state.current, message });
					if (r.skipped) { snapTimer = setTimeout(() => snapshot(message), 15000); return; }
					if (r.committed && state.side === "history") renderSide();
					if (r.committed) renderHeat();
					return r.committed;
				} catch (e) { if (message) toast(String(e.message || e), true); }
			}

			// ----- editor events -----
			editor.addEventListener("input", () => { scheduleSave(); renderPreview(); updateSuggest(); });
			editor.addEventListener("keydown", (e) => {
				if (!suggest.hidden && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) { suggestKey(e); return; }
				if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveVersion(); }
			});
			editor.addEventListener("blur", () => { setTimeout(() => { suggest.hidden = true; }, 150); flushSave(); });
			titleIn.addEventListener("change", async () => {
				if (!state.current) return;
				const folder = state.current.includes("/") ? state.current.slice(0, state.current.lastIndexOf("/") + 1) : "";
				const to = folder + titleIn.value.trim();
				if (!titleIn.value.trim() || to + ".md" === state.current) { titleIn.value = titleOf(state.current); return; }
				await flushSave();
				try {
					const r = await ctx.call("rename", { from: state.current, to });
					state.current = r.rel; store.last = r.rel; saveStore(store);
					toast(r.linksUpdated ? `Renamed; updated links in ${r.linksUpdated} note(s).` : "Renamed.");
					await refreshList(); openNote(r.rel);
				} catch (e) { toast(String(e.message || e), true); titleIn.value = titleOf(state.current); }
			});
			async function saveVersion() {
				await flushSave();
				const committed = await snapshot();
				toast(!state.versioned ? "Saved. (Version history needs The Learning Space to be a git repo.)" : committed ? "Version saved." : "No changes since the last version.");
			}
			versionBtn.addEventListener("click", saveVersion);

			// ----- preview -----
			function renderPreview(now) {
				clearTimeout(previewTimer);
				if (state.mode === "write") return;
				const run = () => {
					const text = linkify(editor.value);
					if (!ctx.ui || !ctx.ui.mountMarkdown) { preview.replaceChildren(h("pre", { class: "nb-pre", text: editor.value })); return; }
					if (mdHandle) mdHandle.update({ text });
					else mdHandle = ctx.ui.mountMarkdown(preview, { text }, { signal: mdController.signal });
				};
				if (now) run(); else previewTimer = setTimeout(run, 250);
			}
			preview.addEventListener("click", (e) => {
				const a = e.target.closest && e.target.closest("a[href]");
				if (!a) return;
				const href = a.getAttribute("href") || "";
				if (href.startsWith("#lhnote:")) { e.preventDefault(); e.stopPropagation(); followLink(decodeURIComponent(href.slice(8))); }
				else if (href.startsWith("#lhsrc:")) { e.preventDefault(); e.stopPropagation(); openSource(decodeURIComponent(href.slice(7))); }
			}, true);
			async function followLink(title) {
				const t = title.toLowerCase();
				const hit = state.notes.find((n) => n.title.toLowerCase() === t || n.rel.toLowerCase() === t + ".md");
				if (hit) { openNote(hit.rel); return; }
				if (!confirm(`"${title}" doesn't exist yet. Create it?`)) return;
				createNote(title);
			}

			function setMode(m) {
				state.mode = m; store.mode = m; saveStore(store);
				root.dataset.mode = m;
				modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === m)));
				if (m !== "write") renderPreview(true);
			}
			function setSide(k) {
				state.side = k; store.side = k; saveStore(store);
				sideBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.side === k)));
				renderSide();
			}

			// ----- create -----
			async function createNote(name) {
				const n = String(name || "").trim();
				if (!n) { newName.focus(); return; }
				try {
					const r = await ctx.call("create", { rel: n });
					newName.value = "";
					await refreshList(); openNote(r.rel);
				} catch (e) { toast(String(e.message || e), true); }
			}

			// ----- side panel: backlinks / history -----
			async function renderSide() {
				if (!state.current) { side.replaceChildren(); return; }
				const rel = state.current;
				if (state.side === "links") {
					side.replaceChildren(h("h3", { text: "Backlinks" }), h("p", { class: "nb-muted", text: "Loading…" }));
					let r; try { r = await ctx.call("backlinks", { rel }); } catch (e) { side.replaceChildren(h("p", { class: "nb-muted", text: String(e.message || e) })); return; }
					if (rel !== state.current || state.side !== "links") return;
					const outgoing = [...new Set([...editor.value.matchAll(/\[\[([^\]|#\n]+)/g)].map((m) => m[1].trim()))];
					side.replaceChildren(
						h("h3", { text: "Linked from" }),
						...(r.backlinks.length ? r.backlinks.map((b) => h("div", { class: "nb-link" }, h("button", { class: "nb-a", text: b.title, onclick: () => openNote(b.rel) }), ...b.hits.map((x) => h("small", { class: "nb-muted", text: x.text })))) : [h("p", { class: "nb-muted", text: "No notes link here yet." })]),
						h("h3", { text: "Links to" }),
						...(outgoing.length ? outgoing.map((t) => t.toLowerCase().startsWith("src:")
							? h("button", { class: "nb-a nb-src", text: "📄 " + t.slice(4), onclick: () => openSource(t.slice(4)) })
							: h("button", { class: "nb-a" + (state.notes.some((n) => n.title.toLowerCase() === t.toLowerCase()) ? "" : " nb-missing"), text: t, onclick: () => followLink(t) })) : [h("p", { class: "nb-muted", text: "No links yet." })]));
					return;
				}
				side.replaceChildren(h("h3", { text: "History" }), h("p", { class: "nb-muted", text: "Loading…" }));
				let r; try { r = await ctx.call("history", { rel }); } catch (e) { side.replaceChildren(h("p", { class: "nb-muted", text: String(e.message || e) })); return; }
				if (rel !== state.current || state.side !== "history") return;
				if (!r.versioned) { side.replaceChildren(h("h3", { text: "History" }), h("p", { class: "nb-muted", text: "Version history needs The Learning Space to be a git repo (Harness Sync settings)." })); return; }
				const versions = r.versions.slice().reverse(); // oldest → newest
				side.replaceChildren(h("h3", { text: "History" }),
					h("p", { class: "nb-muted", text: `${r.versions.length} version${r.versions.length === 1 ? "" : "s"} · ${r.words} words now${r.dirty ? " · unsaved changes since the last version" : ""}` }),
					timeline(versions, r.dirty),
					h("ol", { class: "nb-versions", reversed: true }, ...r.versions.map((v) => h("li", {},
						h("button", { class: "nb-a" + (state.viewing === v.hash ? " nb-active" : ""), onclick: () => viewVersion(v) }, fmtDate(v.date)),
						h("small", { class: "nb-muted" }, h("span", { class: "nb-add", text: `+${v.added}` }), " ", h("span", { class: "nb-del", text: `−${v.removed}` }), " " + v.subject)))));
			}
			// Timeline: one column per version; green bars up = lines added, red down = removed.
			function timeline(versions, dirty) {
				const W = 260, H = 90, mid = 50, n = versions.length + (dirty ? 1 : 0);
				const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "nb-timeline", role: "img", "aria-label": "Version timeline: lines added and removed per version" });
				svg.append(s("line", { x1: 0, x2: W, y1: mid, y2: mid, class: "nb-axis" }));
				if (!n) return svg;
				const max = Math.max(1, ...versions.map((v) => Math.max(v.added, v.removed)));
				const step = W / Math.max(n, 1), bw = Math.max(2, Math.min(14, step * 0.6));
				versions.forEach((v, i) => {
					const x = i * step + step / 2;
					const up = (Math.sqrt(v.added / max)) * (mid - 8), down = (Math.sqrt(v.removed / max)) * (H - mid - 8);
					const g = s("g", { class: "nb-ver" + (state.viewing === v.hash ? " nb-sel" : ""), tabindex: "0", role: "button" },
						s("title", {}, `${fmtDate(v.date)}: +${v.added} −${v.removed} · ${v.subject}`),
						s("rect", { x: x - bw / 2, y: mid - up, width: bw, height: Math.max(1, up), class: "nb-bar-add" }),
						s("rect", { x: x - bw / 2, y: mid, width: bw, height: Math.max(0, down), class: "nb-bar-del" }),
						s("circle", { cx: x, cy: mid, r: 3, class: "nb-dot" }));
					g.addEventListener("click", () => viewVersion(v));
					g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); viewVersion(v); } });
					svg.append(g);
				});
				if (dirty) svg.append(s("circle", { cx: (n - 1) * step + step / 2, cy: mid, r: 3, class: "nb-dot nb-now" }, s("title", {}, "Now (not yet a version)")));
				return svg;
			}
			async function viewVersion(v) {
				let r; try { r = await ctx.call("version", { rel: state.current, hash: v.hash }); } catch (e) { toast(String(e.message || e), true); return; }
				state.viewing = v.hash;
				const diff = lineDiff(r.text, editor.value);
				const changed = diff.filter((d) => d.op !== " ").length;
				compare.replaceChildren(
					h("div", { class: "nb-compare-head" },
						h("b", { text: `Version from ${fmtDate(v.date)}${r.deleted ? " (the note was deleted or moved in this version)" : ""}` }), h("span", { class: "nb-muted", text: changed ? ` · ${changed} line(s) differ from now` : " · identical to now" }),
						h("button", { class: "nb-btn", text: "Restore this version", onclick: () => {
							if (!confirm("Replace the current text with this version? The current text stays in history as a version.")) return;
							snapshot("notes: before restoring " + v.hash.slice(0, 7)).finally(() => { editor.value = r.text; scheduleSave(); renderPreview(true); closeCompare(); });
						} }),
						h("button", { class: "nb-btn", text: "Close", onclick: closeCompare })),
					h("div", { class: "nb-legend nb-muted" }, h("span", { class: "nb-del", text: "− only in that version" }), "  ", h("span", { class: "nb-add", text: "+ added since" })),
					h("pre", { class: "nb-diff" }, ...diff.map((d) => h("div", { class: d.op === "+" ? "nb-d-add" : d.op === "-" ? "nb-d-del" : "" }, (d.op === " " ? "  " : d.op + " ") + d.t))));
				root.dataset.compare = "on"; compare.hidden = false;
				renderSide();
			}
			function closeCompare() { state.viewing = null; compare.hidden = true; delete root.dataset.compare; renderSide(); }

			// ----- cite source -----
			citeBtn.addEventListener("click", () => { insertAtCaret("[[src:"); updateSuggest(); });
			function insertAtCaret(text) {
				editor.focus();
				const { selectionStart: a, selectionEnd: b } = editor;
				editor.setRangeText(text, a, b, "end");
				scheduleSave(); renderPreview();
			}

			// ----- [[ autocomplete (notes and src: sources) -----
			let sugg = [], suggIdx = 0, suggToken = 0;
			async function updateSuggest() {
				const before = editor.value.slice(0, editor.selectionStart);
				const m = before.match(/\[\[([^\]\n]*)$/);
				if (!m) { suggest.hidden = true; return; }
				const q = m[1];
				const token = ++suggToken;
				if (q.toLowerCase().startsWith("src:")) {
					let r; try { r = await ctx.call("sources", { query: q.slice(4) }); } catch { return; }
					if (token !== suggToken) return;
					sugg = r.sources.map((x) => ({ label: "📄 " + x.rel, insert: "src:" + x.rel }));
				} else {
					const ql = q.toLowerCase();
					sugg = state.notes.filter((n) => n.rel.toLowerCase().includes(ql)).slice(0, 12).map((n) => ({ label: n.rel.replace(/\.md$/, ""), insert: n.title }));
					sugg.push({ label: "📄 Cite a library source…", insert: "src:", keepOpen: true });
				}
				suggIdx = 0;
				renderSuggest();
			}
			function renderSuggest() {
				if (!sugg.length) { suggest.hidden = true; return; }
				suggest.replaceChildren(...sugg.map((x, i) => h("li", { role: "option", "aria-selected": String(i === suggIdx), class: i === suggIdx ? "nb-on" : "", text: x.label, onmousedown: (e) => { e.preventDefault(); pick(i); } })));
				const r = editor.getBoundingClientRect(), rr = root.getBoundingClientRect();
				suggest.style.left = (r.left - rr.left + 12) + "px";
				suggest.style.top = (r.top - rr.top + 12) + "px";
				suggest.hidden = false;
			}
			function suggestKey(e) {
				if (e.key === "Escape") { suggest.hidden = true; e.preventDefault(); return; }
				if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); suggIdx = (suggIdx + (e.key === "ArrowDown" ? 1 : sugg.length - 1)) % sugg.length; renderSuggest(); return; }
				e.preventDefault(); pick(suggIdx);
			}
			function pick(i) {
				const x = sugg[i]; if (!x) return;
				const pos = editor.selectionStart, before = editor.value.slice(0, pos);
				const start = before.lastIndexOf("[[") + 2;
				const after = editor.value.slice(pos);
				const close = x.keepOpen || after.startsWith("]]") ? "" : "]]";
				editor.setRangeText(x.insert + close, start, pos, "end");
				scheduleSave(); renderPreview();
				if (x.keepOpen) updateSuggest(); else suggest.hidden = true;
			}

			// ----- start -----
			setMode(state.mode); setSide(state.side);
			showEditor(false);
			refreshList().then(() => {
				const want = pendingOpen || store.last;
				pendingOpen = null;
				if (want && state.notes.some((n) => n.rel === want)) openNote(want);
			});
			const offResync = ctx.onResync(refreshList);
			signal.addEventListener("abort", () => {
				offResync();
				clearTimeout(saveTimer); clearTimeout(previewTimer);
				if (state.dirty && state.current) ctx.call("write", { rel: state.current, text: editor.value, baseMtimeMs: state.mtimeMs }).then(() => ctx.call("snapshot", { rel: state.current })).catch(() => {});
				else if (state.current) ctx.call("snapshot", { rel: state.current }).catch(() => {});
				clearTimeout(snapTimer);
			});
		},
	});

	ctx.registerAction({ id: "open-notebook", name: "Notebook", icon: ICON_BOOK, shortcut: { scope: "app", defaultBinding: "mod+shift+o" }, run: () => ctx.app.openView("notebook") });
	ctx.placeAction({ id: "open-notebook-sidebar", actionId: "open-notebook", location: "sidebar" });

	// ======================= Quick note (in sessions) =======================
	let pop = null;
	function closePop() { pop?.remove(); pop = null; }
	ctx.registerAction({
		id: "quick-note",
		name: "Quick note",
		icon: ICON_NOTE,
		shortcut: { scope: "app", defaultBinding: "mod+shift+n" },
		run: async (c) => {
			if (pop) { closePop(); return; }
			const sel = String(window.getSelection ? window.getSelection() : "").trim();
			let title = "Inbox";
			if (c.surface === "session") {
				try { title = "Sessions/" + (await ctx.call("sessionTitle", { id: c.sessionId })).title; } catch { /* keep Inbox */ }
			}
			const target = h("input", { class: "nb-input", type: "text", value: title, "aria-label": "Note to append to" });
			const ta = h("textarea", { class: "nb-pop-text", rows: "6", placeholder: "In your own words: what just clicked, a question, a derivation step…", "aria-label": "Quick note" });
			if (sel) ta.value = sel.split("\n").map((l) => "> " + l).join("\n") + "\n\n";
			const saveBtn = h("button", { class: "nb-btn nb-primary", text: "Save" });
			const save = async () => {
				try {
					const r = await ctx.call("append", { rel: target.value.trim() || "Inbox", text: ta.value, header: c.surface === "session" ? `Notes from the LearnHarness session "${title.replace(/^Sessions\//, "")}".` : null });
					closePop(); toast(`Added to ${titleOf(r.rel)}.`);
				} catch (e) { toast(String(e.message || e), true); }
			};
			saveBtn.addEventListener("click", save);
			ta.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); save(); } if (e.key === "Escape") closePop(); });
			pop = h("div", { class: "nb-pop", role: "dialog", "aria-label": "Quick note" },
				h("div", { class: "nb-pop-head" }, h("b", { text: "Quick note" }), h("button", { class: "nb-btn nb-quiet", text: "✕", "aria-label": "Close", onclick: closePop })),
				h("label", { class: "nb-muted", text: "Append to" }), target, ta,
				h("div", { class: "nb-pop-foot" }, h("span", { class: "nb-muted", text: "Ctrl+Enter to save" }),
					h("button", { class: "nb-btn", text: "Open notebook", onclick: () => { pendingOpen = (target.value.trim() || "Inbox") + ".md"; closePop(); ctx.app.openView("notebook"); } }), saveBtn));
			document.body.appendChild(pop);
			ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
		},
	});
	ctx.placeAction({ id: "quick-note-top", actionId: "quick-note", location: "top-bar", sessions: ["teaching", "practice"] });

	return () => { closePop(); clearTimeout(toastTimer); toastEl?.remove(); toastEl = null; };
}
