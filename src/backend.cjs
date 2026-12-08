"use strict";
// Notebook: the learner's own Markdown notes in <learning data>/notes, with
// wikilinks, backlinks, source citations into the notes library, and version
// history from the learning-data git repo ("The Learning Space").
// Agents get read-only access to the notes; only the learner writes them.
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 5000;

function findGit() {
	for (const d of [...String(process.env.PATH || "").split(path.delimiter), "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]) {
		if (!d) continue;
		const p = path.join(d, "git");
		try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
	}
	return null;
}

exports.activate = function activate(ctx) {
	const dataDir = ctx.learning.directory;
	const notesDir = path.join(dataDir, "notes");
	const libraryDir = path.join(dataDir, "library");
	const GIT = findGit();

	function git(args, timeout = 30000) {
		return new Promise((resolve, reject) => {
			if (!GIT) { reject(new Error("git isn't installed")); return; }
			execFile(GIT, args, { cwd: dataDir, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
				if (err) reject(new Error((stderr || err.message).trim().split("\n").slice(-2).join("\n")));
				else resolve(stdout);
			});
		});
	}
	const hasRepo = () => fs.existsSync(path.join(dataDir, ".git"));

	// ---------- paths ----------
	// A note path is relative to notes/, uses "/", ends in .md and stays inside notes/.
	function notePath(rel, { mustExist = false } = {}) {
		if (typeof rel !== "string") throw new Error("Invalid note path");
		let r = rel.replace(/\\/g, "/").replace(/^\/+/, "").trim();
		if (!r.toLowerCase().endsWith(".md")) r += ".md";
		const parts = r.split("/");
		if (parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".")) || r.length > 300) throw new Error("Invalid note name");
		if (/[<>:"|?*\u0000-\u001f]/.test(r)) throw new Error("Note names can't contain < > : \" | ? *");
		const abs = path.join(notesDir, ...parts);
		if (!abs.startsWith(notesDir + path.sep)) throw new Error("Invalid note path");
		if (mustExist && !fs.existsSync(abs)) throw new Error("Note not found: " + r);
		// Refuse symlinks that leave notes/.
		if (fs.existsSync(abs)) {
			const real = fs.realpathSync(abs);
			const realNotes = fs.realpathSync(notesDir);
			if (!real.startsWith(realNotes + path.sep)) throw new Error("Note is outside the notes folder");
		}
		return { rel: r, abs };
	}
	const titleOf = (rel) => path.posix.basename(rel, ".md");
	const gitRel = (rel) => "notes/" + rel;

	async function walk(dir, base, out, filter) {
		let entries;
		try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
		for (const d of entries) {
			if (out.length >= MAX_FILES || d.name.startsWith(".")) continue;
			const abs = path.join(dir, d.name);
			const rel = base ? base + "/" + d.name : d.name;
			if (d.isDirectory()) await walk(abs, rel, out, filter);
			else if (d.isFile() && filter(d.name)) {
				const st = await fsp.stat(abs);
				out.push({ rel, title: d.name.replace(/\.md$/i, ""), mtimeMs: st.mtimeMs, size: st.size });
			}
		}
		return out;
	}
	const listNotes = async () => (await walk(notesDir, "", [], (n) => n.toLowerCase().endsWith(".md"))) || [];

	async function atomicWrite(abs, text) {
		await fsp.mkdir(path.dirname(abs), { recursive: true });
		const tmp = abs + ".tmp-" + process.pid + "-" + Date.now();
		await fsp.writeFile(tmp, text);
		await fsp.rename(tmp, abs);
	}

	// ---------- notes CRUD ----------
	ctx.handle("list", async () => {
		await fsp.mkdir(notesDir, { recursive: true });
		const notes = await listNotes();
		notes.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: "base" }));
		return { notes, versioned: hasRepo() && !!GIT };
	});

	ctx.handle("read", async (input) => {
		const { rel, abs } = notePath(input && input.rel, { mustExist: true });
		const st = await fsp.stat(abs);
		if (st.size > MAX_NOTE_BYTES) throw new Error("Note is too large to open here.");
		return { rel, text: await fsp.readFile(abs, "utf8"), mtimeMs: st.mtimeMs };
	});

	// Save with a stale-write check: baseMtimeMs must match what the editor loaded.
	ctx.handle("write", async (input) => {
		const { rel, abs } = notePath(input && input.rel);
		const text = String((input && input.text) ?? "");
		if (Buffer.byteLength(text) > MAX_NOTE_BYTES) throw new Error("Note is too large (2 MiB limit).");
		if (input.baseMtimeMs != null && fs.existsSync(abs)) {
			const cur = (await fsp.stat(abs)).mtimeMs;
			if (Math.abs(cur - input.baseMtimeMs) > 1) return { conflict: true, rel, mtimeMs: cur };
		}
		await atomicWrite(abs, text);
		return { rel, mtimeMs: (await fsp.stat(abs)).mtimeMs };
	});

	ctx.handle("create", async (input) => {
		const { rel, abs } = notePath(input && input.rel);
		if (fs.existsSync(abs)) throw new Error("A note with that name already exists.");
		const body = typeof input.text === "string" ? input.text : `# ${titleOf(rel)}\n\n`;
		await atomicWrite(abs, body);
		return { rel, mtimeMs: (await fsp.stat(abs)).mtimeMs };
	});

	ctx.handle("rename", async (input) => {
		const from = notePath(input && input.from, { mustExist: true });
		const to = notePath(input && input.to);
		if (fs.existsSync(to.abs)) throw new Error("A note with that name already exists.");
		await fsp.mkdir(path.dirname(to.abs), { recursive: true });
		await fsp.rename(from.abs, to.abs);
		// Record the rename as one version so history follows the note.
		if (hasRepo() && !fs.existsSync(path.join(dataDir, ".git", "index.lock"))) {
			try {
				await git(["add", "-A", "--", gitRel(from.rel), gitRel(to.rel)]);
				await git(["commit", "--quiet", "-m", `notes: rename ${titleOf(from.rel)} → ${titleOf(to.rel)}`, "--", gitRel(from.rel), gitRel(to.rel)]);
			} catch { /* untracked or nothing to commit: Harness Sync will pick it up */ }
		}
		// Update [[Old title]] links in other notes.
		const oldT = titleOf(from.rel), newT = titleOf(to.rel);
		let updated = 0;
		if (oldT !== newT) {
			const re = new RegExp("\\[\\[" + oldT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\|[^\\]]*)?\\]\\]", "g");
			for (const n of await listNotes()) {
				const abs = path.join(notesDir, ...n.rel.split("/"));
				const text = await fsp.readFile(abs, "utf8");
				const next = text.replace(re, (_m, alias) => `[[${newT}${alias || ""}]]`);
				if (next !== text) { await atomicWrite(abs, next); updated++; }
			}
		}
		return { rel: to.rel, linksUpdated: updated };
	});

	// Delete = move to notes/.trash (recoverable; history stays in git too).
	ctx.handle("trash", async (input) => {
		const { rel, abs } = notePath(input && input.rel, { mustExist: true });
		const dest = path.join(notesDir, ".trash", new Date().toISOString().replace(/[:.]/g, "-") + "--" + rel.replace(/\//g, "__"));
		await fsp.mkdir(path.dirname(dest), { recursive: true });
		await fsp.rename(abs, dest);
		return { rel };
	});

	// Append a quick capture to a note (created if missing), e.g. from a session.
	ctx.handle("append", async (input) => {
		const { rel, abs } = notePath(input && input.rel);
		const text = String((input && input.text) || "").trim();
		if (!text) throw new Error("Nothing to save.");
		let cur = "";
		try { cur = await fsp.readFile(abs, "utf8"); } catch { cur = `# ${titleOf(rel)}\n`; if (input.header) cur += "\n" + String(input.header).trim() + "\n"; }
		const stamp = new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
		await atomicWrite(abs, cur.replace(/\s*$/, "\n") + `\n## ${stamp}\n\n${text}\n`);
		return { rel };
	});

	// Session title as a safe note name, for Quick note's default target.
	ctx.handle("sessionTitle", (input) => {
		const id = input && typeof input.id === "string" ? input.id : "";
		const session = ctx.learning.listSessions().find((x) => x.id === id);
		if (!session) throw new Error("Session not found");
		const clean = String(session.title || "Untitled session").replace(/[<>:"|?*\/\\\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 80) || "Untitled session";
		return { title: clean };
	});

	// ---------- links, search, sources ----------
	const LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
	ctx.handle("backlinks", async (input) => {
		const target = titleOf(notePath(input && input.rel).rel).toLowerCase();
		const out = [];
		for (const n of await listNotes()) {
			if (n.title.toLowerCase() === target) continue;
			const text = await fsp.readFile(path.join(notesDir, ...n.rel.split("/")), "utf8");
			const lines = text.split("\n");
			const hits = [];
			lines.forEach((line, i) => {
				for (const m of line.matchAll(LINK)) if (m[1].trim().toLowerCase() === target) { hits.push({ line: i + 1, text: line.trim().slice(0, 200) }); break; }
			});
			if (hits.length) out.push({ rel: n.rel, title: n.title, hits: hits.slice(0, 5) });
		}
		return { backlinks: out };
	});

	async function search(query, limit) {
		const q = String(query || "").trim().toLowerCase();
		if (!q) return [];
		const words = q.split(/\s+/).filter(Boolean);
		const out = [];
		for (const n of await listNotes()) {
			const text = await fsp.readFile(path.join(notesDir, ...n.rel.split("/")), "utf8");
			const low = text.toLowerCase();
			const titleHit = words.every((w) => n.title.toLowerCase().includes(w));
			if (!titleHit && !words.every((w) => low.includes(w))) continue;
			const i = low.indexOf(words[0]);
			const snippet = i >= 0 ? text.slice(Math.max(0, i - 60), i + 140).replace(/\s+/g, " ").trim() : text.slice(0, 160).replace(/\s+/g, " ");
			out.push({ rel: n.rel, title: n.title, snippet, score: (titleHit ? 10 : 0) + words.reduce((s, w) => s + low.split(w).length - 1, 0), text });
		}
		return out.sort((a, b) => b.score - a.score).slice(0, limit);
	}
	ctx.handle("search", async (input) => ({ results: (await search(input && input.query, 50)).map(({ text, ...r }) => r) }));

	ctx.handle("sources", async (input) => {
		const q = String((input && input.query) || "").trim().toLowerCase();
		const files = (await walk(libraryDir, "", [], (n) => /\.(pdf|md|markdown|tex|txt|html?)$/i.test(n))) || [];
		return { sources: files.filter((f) => !q || f.rel.toLowerCase().includes(q)).slice(0, 60).map((f) => ({ rel: f.rel, title: f.title })) };
	});

	// ---------- versions (git) ----------

	ctx.handle("history", async (input) => {
		const { rel, abs } = notePath(input && input.rel, { mustExist: true });
		if (!hasRepo()) return { versioned: false, versions: [] };
		const out = await git(["log", "--follow", "--format=@@%H|%cI|%s", "--numstat", "-n", "200", "--", gitRel(rel)]).catch(() => "");
		const versions = [];
		for (const block of out.split("@@").filter(Boolean)) {
			const [head, ...rest] = block.trim().split("\n");
			const [hash, date, ...subj] = head.split("|");
			const stat = rest.find((l) => /^\d+\t\d+\t/.test(l));
			const [added, removed] = stat ? stat.split("\t").map(Number) : [0, 0];
			versions.push({ hash, date, subject: subj.join("|"), added, removed });
		}
		let dirty = false;
		try { dirty = !!(await git(["status", "--porcelain", "--", gitRel(rel)])).trim(); } catch { /* ignore */ }
		const text = await fsp.readFile(abs, "utf8");
		return { versioned: true, versions, dirty, words: (text.match(/\S+/g) || []).length };
	});

	ctx.handle("version", async (input) => {
		const { rel } = notePath(input && input.rel);
		const hash = String((input && input.hash) || "");
		if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error("Invalid version");
		// --follow may surface an older path; try the current path, then the name at that commit.
		try { return { text: await git(["show", `${hash}:${gitRel(rel)}`]) }; }
		catch {
			const names = (await git(["show", "--name-only", "--format=", hash, "--", "notes/"])).split("\n").filter((n) => n.endsWith(path.posix.basename(rel)));
			// The note didn't exist at that commit (it was deleted or moved there).
			if (!names.length) return { text: "", deleted: true };
			return { text: await git(["show", `${hash}:${names[0]}`]) };
		}
	});

	// Commit just this note ("a version"). Safe beside Harness Sync: busy index → retry later.
	ctx.handle("snapshot", async (input) => {
		const { rel } = notePath(input && input.rel, { mustExist: true });
		if (!hasRepo()) return { versioned: false };
		if (fs.existsSync(path.join(dataDir, ".git", "index.lock"))) return { skipped: "busy" };
		const p = gitRel(rel);
		const status = (await git(["status", "--porcelain", "--", p])).trim();
		if (!status) return { committed: false };
		await git(["add", "--", p]);
		const msg = (input && typeof input.message === "string" && input.message.trim()) ? input.message.trim().slice(0, 200) : `notes: ${titleOf(rel)}`;
		await git(["commit", "--quiet", "-m", msg, "--", p]);
		return { committed: true };
	});

	// Notebook-wide activity: versions per day and per note over ~6 months.
	ctx.handle("activity", async () => {
		if (!hasRepo()) return { versioned: false, days: {} };
		const out = await git(["log", "--since=182 days ago", "--format=@@%cs", "--name-only", "--", "notes/"]).catch(() => "");
		const days = {}, perNote = {};
		for (const block of out.split("@@").filter(Boolean)) {
			const [day, ...files] = block.trim().split("\n");
			days[day] = (days[day] || 0) + 1;
			for (const f of files) if (f.startsWith("notes/") && f.endsWith(".md")) perNote[f.slice(6)] = (perNote[f.slice(6)] || 0) + 1;
		}
		return { versioned: true, days, perNote };
	});

	// ---------- agents: read-only access to the learner's notes ----------
	ctx.registerInstructions({
		agents: ["teacher", "practice"],
		text: "Notebook plugin: the learner keeps their own Markdown notes. When a topic starts, you may call learner_notes to see what they have already written about it, and build on their own words and notation. Notes are theirs: never claim to have edited them, and when something is worth keeping, ask the learner to write it in their own words rather than writing it for them. Cite library sources in the form [[src:Folder/File.pdf#p3]] so the learner can paste them into notes.",
	});
	ctx.registerTools({
		agents: ["teacher", "practice"],
		create: () => [{
			name: "learner_notes",
			label: "Learner's notes",
			description: "Read the learner's own notes (read-only). With a query, returns the best-matching notes' text; without one, lists note titles.",
			parameters: { type: "object", properties: { query: { type: "string", maxLength: 200 } }, additionalProperties: false },
			execute: async (_id, input, signal) => {
				if ((signal && signal.aborted) || ctx.signal.aborted) throw new Error("Cancelled");
				if (!input || !input.query) {
					const notes = await listNotes();
					return { content: [{ type: "text", text: notes.length ? "Learner's notes:\n" + notes.map((n) => "- " + n.rel).join("\n") : "The learner has no notes yet." }], details: { count: notes.length } };
				}
				const hits = await search(input.query, 3);
				const text = hits.length
					? hits.map((h) => `### ${h.title} (${h.rel})\n${h.text.length > 3000 ? h.text.slice(0, 3000) + "\n…" : h.text}`).join("\n\n")
					: `No notes match "${input.query}".`;
				return { content: [{ type: "text", text }], details: { matches: hits.length } };
			},
		}],
	});
};
