"""
Test navigateur (phase 4.11) : cohérence de la série, vrai FFmpeg local, aucun modèle téléchargé, aucun réseau.
Parcours S26 : projet → jeu de référence (image importée) → seuils → profil enregistré → contrôle d'une vidéo conforme,
puis d'une vidéo sombre d'une autre palette (dérive signalée) ; mention « pas une reconnaissance de visage ». Puis PC.
Usage : python3 tests/e2e/coherence.py <url> <code_installation> [dossier_captures]
"""
import os
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
FX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../apps/backend/test/fixtures/")


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


def upload_in_picker(page, button, file):
    page.get_by_role("button", name=button).click()
    page.get_by_role("dialog").last.locator("input[type=file]").set_input_files(FX + file)
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, outside = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    host = urlparse(BASE).hostname
    page.on("request", lambda r: outside.append(r.url) if urlparse(r.url).hostname not in (host, None) and not r.url.startswith(("data:", "blob:")) else None)

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    project = page.evaluate("async () => (await (await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Le Café du Coin' }) })).json()).project.id")

    page.goto(f"{BASE}/projects/{project}")
    coh = page.locator("section[aria-labelledby='coh-title']")
    expect(coh).to_contain_text("pas une reconnaissance de visage")
    expect(coh.get_by_role("button", name="Enregistrer le profil")).to_be_disabled()
    upload_in_picker(page, "Ajouter une image de référence", "ref-a.png")
    expect(coh.get_by_role("list", name="Jeu de référence").get_by_role("img")).to_have_count(1)
    coh.get_by_role("button", name="Enregistrer le profil").click()
    expect(coh).to_contain_text("Profil enregistré")

    upload_in_picker(page, "Contrôler une vidéo", "clip-a.mp4")
    expect(coh.get_by_test_id("coherence")).to_contain_text("conforme à la série", timeout=30000)
    shot(page, "coherence-1-conforme")
    upload_in_picker(page, "Contrôler une vidéo", "clip-dark.mp4")
    expect(coh.get_by_test_id("coherence")).to_contain_text("dérive possible", timeout=30000)
    expect(coh.get_by_test_id("coherence")).to_contain_text("Palette")
    shot(page, "coherence-2-derive")

    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pcp = pc.new_page()
    pcp.on("pageerror", lambda e: errors.append(str(e)))
    pcp.goto(f"{BASE}/projects/{project}")
    expect(pcp.locator("section[aria-labelledby='coh-title']")).to_contain_text("Profil version 1")
    shot(pcp, "coherence-3-pc")

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK coherence — jeu de référence, seuils, vidéo conforme et dérive détectée ; vrai FFmpeg local, aucun modèle ; téléphone + PC")
