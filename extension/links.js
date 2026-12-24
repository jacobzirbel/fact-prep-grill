// @ts-check
// Turns file references and URLs in an item's rendered text into links, such
// as the `main.go:400-412` in `(src: ...)`. A path is linked only when it
// exists, so prose like `tools/list` stays plain text.
const fs = require('fs');
const path = require('path');

// A URL, or a path with an optional :line or :line-line.
const REF_RE = /(https?:\/\/[^\s<>()"'`,;]+)|(\/?(?:[\w.@+-]+\/)*[\w.@+-]+\/?)(?::(\d+)(?:-(\d+))?)?/g;

/**
 * Where a cited path may be relative to: the topic folder and each folder
 * above it up to the repository root, then the workspace folders.
 * @param {string} dir @param {string[]} workspaces
 */
function basesFor(dir, workspaces) {
  const bases = [];
  for (let d = dir; ; d = path.dirname(d)) {
    bases.push(d);
    if (fs.existsSync(path.join(d, '.git')) || workspaces.includes(d) || path.dirname(d) === d) break;
  }
  return [...new Set([...bases, ...workspaces])];
}

function statOf(file) {
  try { return fs.statSync(file); } catch { return null; }
}

/**
 * Links the references in already-escaped HTML, leaving its tags alone.
 * @param {string} html @param {string[]} bases
 */
function linkify(html, bases) {
  let near = null; // folder of the last file linked: "a/map.md, state.md"
  const link = (match, url, name, line, end) => {
    if (url) {
      const href = url.replace(/[.:]+$/, '');
      return `<a href="${href}">${href}</a>${url.slice(href.length)}`;
    }
    const file = name.replace(/\.+$/, ''); // the sentence's period
    // A bare word is prose unless it has an extension, a slash or a line.
    if (!line && !/\/|\.\w/.test(file)) return match;
    for (const base of near ? [...bases, near] : bases) {
      const full = path.resolve(base, file);
      const stat = statOf(full);
      // Folders only when written as a relative path, so "/" in prose stays.
      if (!stat || (stat.isDirectory() && (path.isAbsolute(file) || !file.includes('/')))) continue;
      if (!stat.isDirectory()) near = path.dirname(full);
      const label = line ? match : file;
      const at = line ? ` data-line="${line}" data-end="${end || line}"` : '';
      return `<a href="#" data-file="${full.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"${at}>${label}</a>${match.slice(label.length)}`;
    }
    return match;
  };
  return html.split(/(<[^>]*>)/).map((part, i) => (i % 2 ? part : part.replace(REF_RE, link))).join('');
}

/**
 * Gives each F, Q, G or V number a hover showing what it refers to. `describe`
 * returns that text, or undefined for a number the topic doesn't have.
 * @param {string} html @param {(id: string) => string | undefined} describe
 */
function annotate(html, describe) {
  let inLink = false;
  return html.split(/(<[^>]*>)/).map((part, i) => {
    if (i % 2) {
      if (/^<a[\s>]/.test(part)) inLink = true;
      else if (part === '</a>') inLink = false;
      return part;
    }
    if (inLink) return part;
    return part.replace(/\b[FQGV]\d+\b/g, (id) => {
      const text = describe(id);
      if (text === undefined) return id;
      const title = `${id}: ${text}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      return `<span class="ref" data-tip="${title}">${id}</span>`;
    });
  }).join('');
}

module.exports = { basesFor, linkify, annotate };
