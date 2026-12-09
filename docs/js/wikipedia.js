// Live Wikipedia lookup for searches that don't have a built-in knowledge panel.
// Off unless the person agreed to it (Settings) because the search words are sent to Wikipedia.
import { getSetting } from "./settings.js";
import { hasConsent } from "./legal.js";

const API = "https://en.wikipedia.org/w/api.php";
const LICENSE = "CC BY-SA 4.0", LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/";
const MAX_CHARS = 600;
const SKIP = new Set(["the", "of", "a", "an", "and", "in", "on", "for", "to", "is", "what", "who", "how", "why", "are", "was", "does", "do"]);
const cache = new Map(); // search words -> panel or null

export const isOn = () => !!getSetting("wikipedia") && hasConsent("wiki");

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9À-ɏ]+/g) || []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
const key = (s) => words(s).filter((w) => !SKIP.has(w));

/** Only look up short, name-like searches. Sums, timers and long questions are left alone. */
function worthAsking(q) {
  const t = q.trim();
  if (t.length < 2 || t.length > 60) return false;
  if (!/[a-z]/i.test(t) || /^[\d\s+\-*/^().,%=x]+$/i.test(t)) return false;
  const w = words(t);
  if (w.length > 6) return false;
  if (w.some((x) => ["timer", "stopwatch", "countdown", "calculator"].includes(x))) return false;
  return true;
}

/** The article must really be about what was searched: every word of its title is in the search, or every word of the search is in the title. */
function relevant(q, title) {
  const a = key(q), b = key(title.replace(/\(.*?\)/g, ""));
  if (!a.length || !b.length) return false;
  return b.every((w) => a.includes(w)) || a.every((w) => b.includes(w));
}

function tidy(text) {
  const t = String(text || "").replace(/\s+/g, " ").replace(/\s*\[\d+\]/g, "").trim();
  if (t.length <= MAX_CHARS) return [t, false];
  const cut = t.slice(0, MAX_CHARS);
  const ends = [...cut.matchAll(/[.!?](?=\s|$)/g)];
  const last = ends.length ? ends[ends.length - 1].index + 1 : 0;
  return [last > 150 ? cut.slice(0, last) : cut.slice(0, cut.lastIndexOf(" ")) + "…", true];
}

const urlFor = (title) => "https://en.wikipedia.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_")).replace(/%28/g, "(").replace(/%29/g, ")").replace(/%2C/g, ",");
const historyFor = (title) => "https://en.wikipedia.org/w/index.php?title=" + encodeURIComponent(title.replace(/ /g, "_")) + "&action=history";

/** Turns the API reply into a panel (or null). Separate from the network so it can be tested. */
export function pickPanel(q, data, today = new Date().toISOString().slice(0, 10)) {
  const pages = ((data && data.query && data.query.pages) || []).slice().sort((x, y) => (x.index || 99) - (y.index || 99));
  for (const p of pages) {
    if (!p || p.missing || !p.title || !p.extract || p.extract.length < 40) continue;
    if (p.pageprops && "disambiguation" in p.pageprops) continue;
    if (/ may (also )?refer to:?$/i.test(p.extract.split("\n")[0] || "")) continue;
    if (!relevant(q, p.title)) continue;
    const [summary, shortened] = tidy(p.extract);
    const rev = p.revisions && p.revisions[0] && p.revisions[0].revid;
    const desc = p.description ? p.description.charAt(0).toUpperCase() + p.description.slice(1) : "Wikipedia";
    return {
      id: "wiki-live", name: p.title, type: desc, aliases: [], summary, facts: [], wiki: p.title.replace(/ /g, "_"), live: true,
      source: { name: "Wikipedia", title: p.title, url: urlFor(p.title), historyUrl: historyFor(p.title), license: LICENSE, licenseUrl: LICENSE_URL, rev: rev || null, fetched: today, shortened },
    };
  }
  return null;
}

/** A knowledge panel from Wikipedia for this search, or null. Never throws and never takes longer than a few seconds. */
export function lookup(q) {
  if (!isOn() || !worthAsking(q)) return Promise.resolve(null);
  const k = key(q).join(" ");
  if (cache.has(k)) return cache.get(k); // the same search asked twice at once shares one request
  const p = fetchPanel(q).catch(() => { cache.delete(k); return null; }); // failures aren't remembered, so a later search can retry
  cache.set(k, p);
  return p;
}

async function fetchPanel(q) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const qs = new URLSearchParams({
      action: "query", format: "json", formatversion: "2", origin: "*", redirects: "1",
      generator: "search", gsrsearch: q.trim(), gsrlimit: "3", gsrnamespace: "0",
      prop: "extracts|description|pageprops|revisions", exintro: "1", explaintext: "1", exlimit: "3", ppprop: "disambiguation", rvprop: "ids",
    });
    const r = await fetch(API + "?" + qs, { signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return pickPanel(q, await r.json());
  } finally {
    clearTimeout(timer);
  }
}
