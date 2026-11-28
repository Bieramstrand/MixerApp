/* Mixer Rezeptimport: macht aus Cocktailname, Rezeptlink oder Foto ein komplettes Rezept.
   Der API Schlüssel liegt als Umgebungsvariable PERPLEXITY_API_KEY in Netlify und nie im Browser. */
const MODEL = "sonar";
const CATS = ["Spirituosen", "Liköre", "Sirup und Bitter", "Alkoholfrei", "Frisch", "Sonstiges"];

function hostOf(u) { try { return new URL(u).host; } catch (e) { return ""; } }
const str = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);
const pick = (x, list, def) => (list.includes(x) ? x : def);

async function pageText(u) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 7000);
    const r = await fetch(u, {
      redirect: "follow", signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1", "Accept-Language": "de-DE,de;q=0.9" },
    });
    clearTimeout(t);
    let html = (await r.text()).slice(0, 600000);
    const ld = (html.match(/<script[^>]+application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) || [])
      .filter((s) => /Recipe/i.test(s)).join("\n").replace(/<[^>]+>/g, " ").slice(0, 6000);
    html = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    return (ld ? "Strukturierte Rezeptdaten: " + ld + "\n" : "") + "Seitentext: " + html.slice(0, 8000);
  } catch (e) { return ""; }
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
  const query = str(body.query, 120);
  const url = str(body.url, 500);
  const image = String(body.image || "");
  const glasses = (Array.isArray(body.glasses) ? body.glasses : []).map((x) => str(x, 30)).slice(0, 12);
  const methods = (Array.isArray(body.methods) ? body.methods : []).map((x) => str(x, 30)).slice(0, 8);
  const have = (Array.isArray(body.have) ? body.have : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 150);

  const sys =
    "Du bist Barkeeper und legst Cocktailrezepte für eine deutsche Hausbar App an. Antworte ausschließlich mit JSON ohne weiteren Text in genau diesem Format: " +
    '{"found":true,"name":"","tagline":"kurz, höchstens 40 Zeichen","desc":"ein bis zwei Sätze","glass":"","base":"","method":"","time":3,"cx":1,"color":"#e0a44a",' +
    '"ings":[{"n":"Zutat","q":"4 cl","o":false,"cat":"Spirituosen"}],"steps":["Schritt"],"garnish":"mit Komma getrennt"}. ' +
    "Alles auf Deutsch, Mengen in cl, TL, Spritzer oder Stück. glass genau eines von: " + glasses.join(", ") + ". method genau eines von: " + methods.join(", ") + ". " +
    "cx ist 1 einfach, 2 mittel, 3 aufwendig. color ist die typische Farbe des fertigen Drinks als Hex. o ist true für optionale Zutaten wie Eis oder Deko. " +
    "cat ist genau eines von: " + CATS.join(", ") + ". " +
    (have.length ? "Wenn eine Zutat einer dieser vorhandenen Zutaten entspricht, verwende genau diesen Namen: " + have.join("; ") + ". " : "") +
    "Erfinde nichts: Wenn du das Rezept nicht sicher erkennst, setze found auf false.";

  let userContent;
  if (url) {
    if (!/^https?:\/\//i.test(url)) return send(400, { ok: false, error: "Der Link ist nicht gültig" });
    const txt = await pageText(url);
    userContent = "Übernimm das Rezept von dieser Seite: " + url + (txt ? "\n" + txt : "");
  } else if (/^data:image\/(jpeg|png|webp);base64,/.test(image) && image.length < 4000000) {
    userContent = [
      { type: "text", text: "Lies das Cocktailrezept auf diesem Foto ab. Wenn nur der Drink zu sehen ist, bestimme ihn und nimm das klassische Rezept." },
      { type: "image_url", image_url: { url: image } },
    ];
  } else if (query) {
    userContent = "Gib mir das klassische, bewährte Rezept für: " + query;
  } else return send(400, { ok: false, error: "Nichts zum Erkennen übergeben" });

  let parsed = null;
  try {
    const res = await fetch("https://api.perplexity.ai/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL, temperature: 0.2, max_tokens: 1400,
        messages: [{ role: "system", content: sys }, { role: "user", content: userContent }],
      }),
    });
    if (!res.ok) return send(502, { ok: false, error: "Perplexity antwortet mit Fehler " + res.status });
    const data = await res.json();
    const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    const a = text.indexOf("{"), b = text.lastIndexOf("}");
    if (a >= 0 && b > a) { try { parsed = JSON.parse(text.slice(a, b + 1)); } catch (e) {} }
  } catch (e) { return send(502, { ok: false, error: "Perplexity ist nicht erreichbar" }); }

  if (!parsed) return send(502, { ok: false, error: "Die Antwort war nicht lesbar" });
  if (parsed.found === false || !str(parsed.name, 60)) return send(200, { ok: true, found: false });

  const ings = (Array.isArray(parsed.ings) ? parsed.ings : []).slice(0, 14).map((x) => ({
    n: str(x && x.n, 40), q: str(x && x.q, 30), o: !!(x && x.o), cat: pick(x && x.cat, CATS, "Sonstiges"),
  })).filter((x) => x.n);
  if (!ings.length) return send(200, { ok: true, found: false });

  return send(200, {
    ok: true, found: true,
    name: str(parsed.name, 60), tagline: str(parsed.tagline, 50), desc: str(parsed.desc, 300),
    glass: pick(parsed.glass, glasses, ""), base: str(parsed.base, 30), method: pick(parsed.method, methods, ""),
    time: Math.max(1, Math.min(30, parseInt(parsed.time, 10) || 3)),
    cx: Math.max(1, Math.min(3, parseInt(parsed.cx, 10) || 1)),
    color: /^#[0-9a-f]{6}$/i.test(String(parsed.color || "")) ? parsed.color : "#e0a44a",
    ings,
    steps: (Array.isArray(parsed.steps) ? parsed.steps : []).map((x) => str(x, 200)).filter(Boolean).slice(0, 10),
    garnish: str(parsed.garnish, 80),
  });
};
