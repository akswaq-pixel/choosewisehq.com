// Serves the site the way GitHub Pages did: same addresses, www and http sent to https://choosewisehq.com, 404.html when present.
// 31 Dec 2026: also keeps the free guides mailing list (POST /api/guides), stored in the GuideList Durable Object of this Worker.
import { DurableObject } from "cloudflare:workers";
const HOME = "choosewisehq.com";
// addresses that never existed but were linked by mistake (Google reported them as 404)
const MOVED = { "/topics/guides.html": "/topics/" };
// SHA-256 of the key that may read the list. The key itself is not in this file.
const ADMIN_HASH = "539bbd8f70c5c0c21961dd3a7438b1f04ebc61d0e85c78b5aefaba34ab0b03cf";
const MAX_PER_DAY = 1000;

export class GuideList extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, joined TEXT, wording TEXT, source TEXT)");
  }
  add(email, wording, source) {
    const now = new Date().toISOString();
    const today = this.sql.exec("SELECT COUNT(*) AS n FROM people WHERE joined >= ?", now.slice(0, 10)).one().n;
    if (today >= MAX_PER_DAY) return false;
    this.sql.exec("INSERT INTO people VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING", email, now, wording, source);
    return true;
  }
  list() {
    return this.sql.exec("SELECT * FROM people ORDER BY joined").toArray();
  }
  remove(email) {
    return this.sql.exec("DELETE FROM people WHERE email = ?", email).rowsWritten > 0;
  }
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function isAdmin(request) {
  const key = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === ADMIN_HASH;
}

// 1 Jan 2027: made-up addresses are refused. Only the part after the @ is looked up, never the whole address.
const TYPOS = {
  "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gamil.com": "gmail.com", "gnail.com": "gmail.com",
  "gmal.com": "gmail.com", "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com",
  "outlook.con": "outlook.com", "yaho.com": "yahoo.com", "yahoo.con": "yahoo.com", "iclod.com": "icloud.com", "icloud.con": "icloud.com",
};
const THROWAWAY = /(^|\.)(mailinator|guerrillamail|guerrillamailblock|sharklasers|10minutemail|temp-mail|tempmail|yopmail|trashmail|getnada|dispostable|maildrop|throwawaymail|fakeinbox|moakt|mohmal)\.[a-z.]+$/;
const MADE_UP = /^(any|my|your|no|fake|some|dummy|example)[._-]?(e-?mail|mail|name|one)?$|^(test|testing|asdf+|qwerty|abc|abcd|aaa+|xxx+|123+|none|nobody|noreply|no-reply|name|email)$/;

async function dns(name, type) {
  let err;
  for (const server of ["https://cloudflare-dns.com/dns-query", "https://dns.google/resolve"]) {
    try {
      const r = await fetch(`${server}?name=${encodeURIComponent(name)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(2500),
      });
      const d = await r.json();
      if (r.ok && (d.Status === 0 || d.Status === 3)) return d;
      err = new Error("dns " + r.status);
    } catch (e) {
      err = e;
    }
  }
  throw err;
}

// "" = fine, otherwise what to tell the visitor
async function emailProblem(email) {
  const [name, domain] = email.split("@");
  if (TYPOS[domain]) return `Did you mean ${name}@${TYPOS[domain]}?`;
  if (MADE_UP.test(name) || THROWAWAY.test(domain)) return "Please use your real email address, so we can send you new guides.";
  if (/^\.|\.$|\.\./.test(name) || !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) return "Please check the email address.";
  const cannot = `${domain} cannot receive email. Please check the address.`;
  try {
    const mx = await dns(domain, "MX");
    if (mx.Status === 3) return cannot; // no such website
    const hosts = (mx.Answer || []).filter((a) => a.type === 15).map((a) => a.data.split(" ").pop());
    if (hosts.length) return hosts.every((h) => h === ".") ? cannot : ""; // "." = the owner says: no email here
    if (mx.Status === 0 && !((await dns(domain, "A")).Answer || []).length) return cannot;
  } catch {
    // the lookup is down: a real visitor must not be turned away
  }
  return "";
}

async function guides(request, env, url) {
  const box = url.hostname === HOME ? env.GUIDE_LIST.jurisdiction("eu") : env.GUIDE_LIST; // the real list stays in the EU (local tests cannot do that)
  const list = box.get(box.idFromName("main"));
  if (request.method === "POST") {
    const from = request.headers.get("origin");
    if (from && from !== url.origin) return json({ error: "Please use the form on our website." }, 403);
    if (Number(request.headers.get("content-length") || 0) > 2000) return json({ error: "Too long." }, 413);
    let d;
    try {
      d = await request.json();
    } catch {
      return json({ error: "Please try again." }, 400);
    }
    if (!d || typeof d !== "object") return json({ error: "Please try again." }, 400);
    if (d.website) return json({ ok: true }); // a hidden box only robots fill in: nothing is saved
    const email = String(d.email || "").trim().toLowerCase();
    if (email.length > 200 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(email)) return json({ error: "Please check the email address." }, 400);
    if (d.remove === true) {
      await list.remove(email); // the answer never says whether the address was on the list
      return json({ ok: true });
    }
    if (d.agree !== true) return json({ error: "Please tick the box first." }, 400);
    const problem = await emailProblem(email);
    if (problem) return json({ error: problem }, 400);
    const ok = await list.add(email, String(d.wording || "").slice(0, 300), String(d.source || "").replace(/[^\w.\-]/g, "").slice(0, 60));
    return ok ? json({ ok: true }) : json({ error: "We are very busy today. Please try again tomorrow." }, 429);
  }
  if (!(await isAdmin(request))) return json({ error: "Not found" }, 404);
  if (request.method === "GET") return json(await list.list());
  if (request.method === "DELETE") {
    const d = await request.json().catch(() => ({})); // in the body, so the address never lands in a web log
    return json({ removed: await list.remove(String(d?.email || "").trim().toLowerCase()) });
  }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www." + HOME || (url.hostname === HOME && url.protocol === "http:")) {
      url.hostname = HOME;
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    const get = (path) => env.ASSETS.fetch(new Request(new URL(path, url.origin), request));
    const path = url.pathname;
    if (path === "/api/guides") return guides(request, env, url);
    if (Object.hasOwn(MOVED, path)) return Response.redirect(url.origin + MOVED[path], 301);
    if (path.endsWith("/")) {
      const page = await get(path + "index.html");
      if (page.status !== 404) return page;
    } else {
      const file = await get(path);
      if (file.status !== 404) {
        if (!path.startsWith("/guides/files/")) return file;
        const pdf = new Response(file.body, file); // the PDFs stay out of Google, the page about them does not
        pdf.headers.set("x-robots-tag", "noindex");
        return pdf;
      }
      const html = await get(path + ".html");
      if (html.status !== 404) return html;
      const folder = await get(path + "/index.html");
      if (folder.status !== 404) return Response.redirect(url.origin + path + "/" + url.search, 301);
    }
    const missing = await env.ASSETS.fetch(new URL("/404.html", url.origin));
    return new Response(missing.status === 200 ? missing.body : "Page not found", {
      status: 404,
      headers: { "content-type": missing.status === 200 ? "text/html; charset=utf-8" : "text/plain; charset=utf-8" },
    });
  },
};
