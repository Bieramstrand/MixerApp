/* Mixer Erkennung: macht aus Barcode, Produktlink oder Flaschenfoto einen fertigen Zutatseintrag.
   Der API Schlüssel liegt als Umgebungsvariable PERPLEXITY_API_KEY in Netlify und nie im Browser. */
const MODEL = "sonar";
const CATS = ["Spirituosen", "Liköre", "Sirup und Bitter", "Alkoholfrei", "Sonstiges"];

function hostOf(u) { try { return new URL(u).host; } catch (e) { return ""; } }

function guessCat(s) {
  s = String(s || "").toLowerCase();
  if (/likör|liqueur|triple sec|curaçao|amaretto|baileys|kahlúa|kahlua|aperol|campari|cointreau/.test(s)) return "Liköre";
  if (/sirup|syrup|bitter|grenadine/.test(s)) return "Sirup und Bitter";
  if (/alkoholfrei|tonic|soda|cola|limonade|saft|juice|ginger/.test(s)) return "Alkoholfrei";
  if (/gin|vodka|wodka|rum|whisk|bourbon|tequila|cognac|brandy|cacha|mezcal|spirit|schnaps/.test(s)) return "Spirituosen";
  return "Sonstiges";
}

function cleanLink(u) {
  try {
    const x = new URL(u);
    if (/(^|\.)amazon\.[a-z.]+$/.test(x.hostname)) {
      const m = x.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/);
      if (m) return "https://www.amazon.de/dp/" + m[1];
    }
    return x.protocol === "https:" ? x.toString() : "";
  } catch (e) { return ""; }
}

async function pageTitle(u) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(u, {
      redirect: "follow", signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", "Accept-Language": "de-DE,de;q=0.9" },
    });
    clearTimeout(t);
    const html = (await r.text()).slice(0, 400000);
    const m = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ||
      html.match(/id=["']productTitle["'][^>]*>\s*([^<]+)/i) || html.match(/<title[^>]*>([^<]+)/i);
    return { title: m ? m[1].replace(/\s+/g, " ").trim().slice(0, 200) : "", final: r.url || u };
  } catch (e) { return { title: "", final: u }; }
}

async function offLookup(ean) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch("https://world.openfoodfacts.org/api/v2/product/" + ean + ".json?fields=product_name,brands,quantity",
      { signal: ctl.signal, headers: { "User-Agent": "MixerApp/1.0 (privat)" } });
    clearTimeout(t);
    const j = await r.json();
    if (j && j.status === 1 && j.product && j.product.product_name) {
      const p = j.product;
      return { name: String(p.product_name), brand: String(p.brands || "").split(",")[0].trim(), size: String(p.quantity || "") };
    }
  } catch (e) {}
  return null;
}

exports.handler = async (event) => {
  const H = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const send = (code, obj) => ({ statusCode: code, headers: H, body: JSON.stringify(obj) });

  if (event.httpMethod !== "POST") return send(405, { ok: false, error: "Nur POST erlaubt" });
  const key = process.env.PERPLEXITY_API_KEY;
  if (!key) return send(500, { ok: false, error: "PERPLEXITY_API_KEY fehlt in Netlify" });

  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "";
  if (origin) {
    const ok = [process.env.URL, process.env.DEPLOY_URL, process.env.DEPLOY_PRIME_URL]
      .map(hostOf).filter(Boolean).concat(["localhost:8888", "localhost:8000"]);
    if (!ok.includes(hostOf(origin))) return send(403, { ok: false, error: "Nicht erlaubt" });
  }

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return send(400, { ok: false, error: "Ungültige Anfrage" }); }

  const ean = String(body.ean || "").replace(/\D/g, "");
  const url = String(body.url || "").trim();
  const image = String(body.image || "");
  let note = "", link = "", off = null, userContent;

  const sys =
    "Du hilfst beim Anlegen von Zutaten für eine Hausbar App auf dem deutschen Markt. Bestimme das Produkt genau. " +
    "Antworte ausschließlich mit JSON ohne weiteren Text in genau diesem Format: " +
    '{"name":"Marke und Produkt kurz, zum Beispiel Tanqueray London Dry Gin","cat":"Spirituosen","size":"0,7 l","abv":"43","price":22.99,"sort":"Gin","found":true} ' +
    "sort ist bei Spirituosen die Sorte, zum Beispiel Gin, Wodka, Rum, Tequila, Mezcal, Whisky, Bourbon, Cachaça, Cognac und Brandy, Pisco, sonst leer. " +
    "cat ist genau eines von: Spirituosen, Liköre, Sirup und Bitter, Alkoholfrei, Sonstiges. " +
    "size ist die Füllmenge, abv der Alkoholgehalt in Prozent als Zahl oder leer. price ist der aktuelle Preis in Euro bei deutschen Händlern " +
    "oder null, wenn du ihn nicht sicher findest. Erfinde nichts: Wenn du das Produkt nicht sicher erkennst, setze found auf false und name auf leer.";

  if (ean) {
    if (ean.length < 8 || ean.length > 14) return send(400, { ok: false, error: "Ungültiger Barcode" });
    off = await offLookup(ean);
    note = "Barcode (EAN) " + ean + "." + (off ? " Eine offene Datenbank nennt dazu: " + [off.brand, off.name, off.size].filter(Boolean).join(", ") + "." : "");
    userContent = note + " Welches Produkt ist das?";
  } else if (url) {
    link = cleanLink(url);
    if (!link) return send(400, { ok: false, error: "Der Link ist nicht gültig" });
    const pg = await pageTitle(link);
    const fin = cleanLink(pg.final);
    if (fin) link = fin;
    userContent = "Produktlink: " + link + (pg.title ? "\nTitel der Seite: " + pg.title : "") + "\nWelches Produkt ist das?";
  } else if (/^data:image\/(jpeg|png|webp);base64,/.test(image) && image.length < 4000000) {
    userContent = [
      { type: "text", text: "Welches Produkt zeigt dieses Foto? Lies das Etikett genau." },
      { type: "image_url", image_url: { url: image } },
    ];
  } else return send(400, { ok: false, error: "Nichts zum Erkennen übergeben" });

  let parsed = null;
  try {
    const res = await fetch("https://api.perplexity.ai/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL, temperature: 0.1, max_tokens: 500,
        messages: [{ role: "system", content: sys }, { role: "user", content: userContent }],
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
      const a = text.indexOf("{"), b = text.lastIndexOf("}");
      if (a >= 0 && b > a) { try { parsed = JSON.parse(text.slice(a, b + 1)); } catch (e) {} }
    } else if (!off) return send(502, { ok: false, error: "Perplexity antwortet mit Fehler " + res.status });
  } catch (e) { if (!off) return send(502, { ok: false, error: "Perplexity ist nicht erreichbar" }); }

  let name = parsed && parsed.found !== false ? String(parsed.name || "").trim() : "";
  let size = parsed ? String(parsed.size || "").trim() : "";
  if (!name && off) { name = [off.brand, off.name].filter(Boolean).join(" ").trim(); size = size || off.size; }
  if (!name) return send(200, { ok: true, found: false });

  let cat = parsed && CATS.includes(parsed.cat) ? parsed.cat : guessCat(name);
  let price = parsed ? parsed.price : null;
  if (typeof price === "string") price = parseFloat(price.replace(/[^0-9,.]/g, "").replace(",", "."));
  if (typeof price !== "number" || !isFinite(price) || price <= 0) price = null;
  return send(200, {
    ok: true, found: true,
    name: name.slice(0, 60), cat, size: size.slice(0, 20),
    abv: String((parsed && parsed.abv) || "").replace(/[^0-9,.]/g, "").slice(0, 5),
    price, link, ean: ean || "",
    sort: cat === "Spirituosen" ? String((parsed && parsed.sort) || "").trim().slice(0, 30) : "",
  });
};
