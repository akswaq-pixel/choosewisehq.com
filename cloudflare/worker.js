// Serves the site the way GitHub Pages did: same addresses, www and http sent to https://choosewisehq.com, 404.html when present.
const HOME = "choosewisehq.com";
// addresses that never existed but were linked by mistake (Google reported them as 404)
const MOVED = { "/topics/guides.html": "/topics/" };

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
    if (Object.hasOwn(MOVED, path)) return Response.redirect(url.origin + MOVED[path], 301);
    if (path.endsWith("/")) {
      const page = await get(path + "index.html");
      if (page.status !== 404) return page;
    } else {
      const file = await get(path);
      if (file.status !== 404) return file;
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
