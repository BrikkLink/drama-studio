"""
Captures de démonstration (vraie appli, pile locale, aucun fournisseur) : téléphone S26 + quelques vues PC.
Usage : python3 tests/e2e/showcase.py <url> <code_installation> <dossier>
"""
import os
import re
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE, OUT = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/") + "/"
FX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../apps/backend/test/fixtures/")


def api(page, method, url, body=None):
    return page.evaluate("""async ([m, u, b]) => { const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); return r.json(); }""", [method, url, body])


def upload(page, name):
    return page.evaluate("""async ([n, b64]) => { const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); const fd = new FormData(); fd.append('file', new File([bin], n)); const r = await fetch('/api/assets', { method: 'POST', body: fd }); return r.json(); }""",
                         [name, __import__("base64").b64encode(open(FX + name, "rb").read()).decode()])


def snap(page, name, full=False):
    page.wait_for_timeout(400)
    page.screenshot(path=f"{OUT}{name}.jpg", full_page=full, type="jpeg", quality=82)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()

    # Données de démo
    pr = api(page, "POST", "/api/projects", {"name": "Le Café du Coin"})["project"]["id"]
    for f in ["img.png", "face.png", "a.wav", "music.wav", "clip-a.mp4", "clip-b.mp4"]:
        upload(page, f)
    assets = {a["name"]: a["id"] for a in api(page, "GET", "/api/assets")["items"]}
    lina = api(page, "POST", "/api/characters", {"name": "Lina", "description": "Serveuse au Café du Coin, 24 ans, vive et ironique.", "personality": "Curieuse, protectrice"})["character"]["id"]
    sami = api(page, "POST", "/api/characters", {"name": "Sami", "description": "Habitué du café, musicien timide."})["character"]["id"]
    for c in (lina, sami):
        api(page, "POST", f"/api/characters/{c}/projects", {"projectId": pr})
    env = api(page, "POST", "/api/environments", {"name": "Café du Coin — salle", "category": "restaurant", "description": "Petit café de quartier, néons orange, comptoir en bois."})
    se = api(page, "POST", f"/api/projects/{pr}/seasons", {"number": 1})["season"]["id"]
    ep = api(page, "POST", f"/api/seasons/{se}/episodes", {"number": 1, "title": "La rencontre", "synopsis": "Lina croise Sami au comptoir un soir de pluie."})["episode"]["id"]
    sq = api(page, "POST", f"/api/episodes/{ep}/sequences", {"title": "Ouverture"})["sequence"]["id"]
    sc = api(page, "POST", f"/api/sequences/{sq}/scenes", {"title": "Le comptoir"})["scene"]["id"]
    for c in (lina, sami):
        api(page, "POST", f"/api/scenes/{sc}/characters", {"characterId": c})
    s1 = api(page, "POST", f"/api/scenes/{sc}/shots", {"title": "Plan large du café", "shotSize": "wide", "cameraMovement": "dolly_in", "durationMs": 5000, "timeOfDay": "night"})["shot"]["id"]
    s2 = api(page, "POST", f"/api/scenes/{sc}/shots", {"title": "Lina au comptoir", "shotSize": "close", "durationMs": 4000})["shot"]["id"]
    api(page, "POST", f"/api/shots/{s2}/characters", {"characterId": lina, "screenPosition": "center"})
    api(page, "POST", f"/api/shots/{s2}/beats", {"kind": "line", "characterId": lina, "line": {"text": "Encore toi ? Le même que d'habitude ?", "lipSync": "voice_over"}})
    img = next(v for k, v in assets.items() if k.startswith("img"))
    api(page, "PATCH", f"/api/assets/{img}", {"isFavorite": True, "category": "reference"})
    api(page, "PUT", f"/api/assets/{img}/tags", {"tags": ["lina", "café", "nuit"]})
    col = api(page, "POST", "/api/collections", {"name": "Épisode 1"})["collection"]["id"]
    api(page, "POST", f"/api/collections/{col}/items", {"assetId": img})
    ca = next(v for k, v in assets.items() if k.startswith("clip-a"))
    cb = next(v for k, v in assets.items() if k.startswith("clip-b"))
    mu = next(v for k, v in assets.items() if k.startswith("music"))
    tl = api(page, "POST", "/api/timelines", {"projectId": pr, "title": "Épisode 1 — montage", "data": {
        "video": [{"id": "v1", "source": {"assetId": ca}}, {"id": "v2", "source": {"assetId": cb}, "transition": {"type": "crossfade", "durationMs": 500}}],
        "audio": [{"id": "m1", "track": "music", "source": {"assetId": mu}, "startMs": 0, "gainDb": -6}],
        "subtitles": [{"startMs": 300, "endMs": 1800, "text": "Encore toi ?"}]}})
    tl_id = tl.get("timeline", {}).get("id")

    # Captures téléphone
    page.goto(f"{BASE}/"); snap(page, "01-dashboard", full=True)
    page.goto(f"{BASE}/characters"); snap(page, "02-characters")
    page.goto(f"{BASE}/characters/{lina}"); snap(page, "03-character")
    page.goto(f"{BASE}/environments"); snap(page, "04-environments")
    page.goto(f"{BASE}/assets"); page.wait_for_function("() => [...document.querySelectorAll('li.card img')].every(i => i.complete)"); snap(page, "05-assets")
    page.get_by_role("button", name=re.compile("^Détails de img")).click(); snap(page, "06-asset-detail")
    page.goto(f"{BASE}/episodes/{ep}"); snap(page, "07-episode", full=True)
    page.goto(f"{BASE}/shots/{s2}"); snap(page, "08-shot")
    page.goto(f"{BASE}/prompts"); snap(page, "09-prompts")
    page.goto(f"{BASE}/scenes/{sc}/production"); snap(page, "10-production")
    page.goto(f"{BASE}/final-cut"); snap(page, "11-finalcut-list")
    if tl_id:
        page.goto(f"{BASE}/timelines/{tl_id}"); snap(page, "12-timeline", full=True)
    page.goto(f"{BASE}/sound"); snap(page, "13-soundlab")
    page.goto(f"{BASE}/settings/providers"); snap(page, "14-providers")

    # Vues PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pg = pc.new_page()
    pg.goto(f"{BASE}/"); snap(pg, "pc-01-dashboard")
    pg.goto(f"{BASE}/episodes/{ep}"); snap(pg, "pc-02-episode")
    if tl_id:
        pg.goto(f"{BASE}/timelines/{tl_id}"); snap(pg, "pc-03-timeline")
    browser.close()
    print("OK showcase")
