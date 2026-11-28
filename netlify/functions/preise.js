/* Mixer Preissuche: fragt Perplexity nach aktuellen Preisen und Aktionen.
   Der API Schlüssel liegt als Umgebungsvariable PERPLEXITY_API_KEY in Netlify und nie im Browser. */
const MODEL = "sonar";

function hostOf(u) { try { return new URL(u).host; } catch (e) { return ""; } }

exports.handler = async (event) => {
  const H = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const send = (code, obj) => ({ statusCode: code, headers: H, body: JSON.stringify(obj) });

  if (event.httpMethod !== "POST") return send(405, { ok: false, error: "Nur POST erlaubt" });
  const key = process.env.PERPLEXITY_API_KEY;
  if (!key) return send(500, { ok: false, error: "PERPLEXITY_API_KEY fehlt in Netlify" });

  /* Nur Aufrufe von der eigenen Seite zulassen, damit niemand deinen Schlüssel verbraucht */
  const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "";
  if (origin) {
    const ok = [process.env.URL, process.env.DEPLOY_URL, process.env.DEPLOY_PRIME_URL]
      .map(hostOf).filter(Boolean).concat(["localhost:8888", "localhost:8000"]);
    if (!ok.includes(hostOf(origin))) return send(403, { ok: false, error: "Nicht erlaubt" });
  }

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return send(400, { ok: false, error: "Ungültige Anfrage" }); }
  const items = Array.isArray(body.items) ? body.items.slice(0, 8) : [];
  const clean = items
    .map((x) => ({
      id: String((x && x.id) || "").slice(0, 60),
      name: String((x && x.name) || "").trim().slice(0, 60),
      hint: String((x && x.hint) || "").slice(0, 40),
    }))
    .filter((x) => x.id && x.name);
  if (!clean.length) return send(400, { ok: false, error: "Keine Zutaten übergeben" });

  const sys =
    "Du bist ein Preisassistent für den deutschen Markt. Suche für jedes Produkt den aktuellen günstigen, " +
    "realistischen Preis in Euro bei deutschen Händlern, bevorzugt Amazon.de, für die genannte Standardgröße. " +
    "Wenn es gerade eine echte Aktion gibt, zum Beispiel Black Friday oder Cyber Week, nenne sie als kurze Notiz " +
    "mit höchstens 40 Zeichen, sonst lass die Notiz leer. Erfinde nichts: Wenn du keinen verlässlichen Preis findest, " +
    "setze price auf null. Antworte ausschließlich mit JSON in genau diesem Format und ohne weiteren Text: " +
    '{"items":[{"id":"...","price":12.99,"deal":""}]}';
  const user =
    "Heutiges Datum: " + new Date().toISOString().slice(0, 10) + "\nProdukte:\n" +
    clean.map((x) => "- id " + x.id + ": " + x.name + (x.hint ? " (" + x.hint + ")" : "")).join("\n");

  let data;
  try {
    const res = await fetch("https://api.perplexity.ai/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        max_tokens: 900,
        search_domain_filter: ["amazon.de", "idealo.de", "mydealz.de"],
        messages: [{ role: "system", content: sys }, { role: "user", content: user }],
      }),
    });
    if (!res.ok) return send(502, { ok: false, error: "Perplexity antwortet mit Fehler " + res.status });
    data = await res.json();
  } catch (e) {
    return send(502, { ok: false, error: "Perplexity ist nicht erreichbar" });
  }

  const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  let parsed = null;
  if (a >= 0 && b > a) { try { parsed = JSON.parse(text.slice(a, b + 1)); } catch (e) {} }
  if (!parsed || !Array.isArray(parsed.items)) return send(502, { ok: false, error: "Die Antwort war nicht lesbar" });

  const wanted = new Set(clean.map((x) => x.id));
  const out = [];
  for (const it of parsed.items) {
    if (!it || !wanted.has(String(it.id))) continue;
    let p = it.price;
    if (typeof p === "string") p = parseFloat(p.replace(/[^0-9,.]/g, "").replace(",", "."));
    if (typeof p !== "number" || !isFinite(p) || p <= 0) p = null;
    out.push({ id: String(it.id), price: p, deal: String(it.deal || "").replace(/\s+/g, " ").trim().slice(0, 60) });
  }
  return send(200, { ok: true, items: out });
};
