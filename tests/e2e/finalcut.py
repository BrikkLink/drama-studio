"""
Test navigateur (phase 7) : Final Cut et Sound Lab, vrai FFmpeg local, aucun fournisseur.
Parcours S26 : nouvelle timeline → 2 clips vidéo + fondu enchaîné → musique → sous-titre → enregistrer → aperçu 720p →
export 1080 × 1920 (dimensions lues par le navigateur) → révisions. Sound Lab : son rangé en « Bruitages », nettoyage
d'un son bruité. Puis Chrome PC. Aucune requête hors du serveur local.
Usage : python3 tests/e2e/finalcut.py <url> <code_installation> [dossier_captures]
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


def upload(page, button, file):
    page.get_by_role("button", name=button).first.click()
    page.get_by_role("dialog").last.locator("input[type=file]").set_input_files(FX + file)
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)


def size(loc):
    loc.evaluate("v => v.readyState >= 1 ? null : new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }))")
    return loc.evaluate("v => [v.videoWidth, v.videoHeight]")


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
    page.evaluate("async () => fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Le Café du Coin' }) })")

    # --- 1. Timeline
    page.goto(f"{BASE}/final-cut")
    page.get_by_label("Projet").select_option(label="Le Café du Coin")
    page.get_by_label("Titre").fill("Épisode 1 — montage")
    page.get_by_role("button", name="Créer").click()
    expect(page.get_by_label("Titre de la timeline")).to_have_value("Épisode 1 — montage")
    upload(page, "Ajouter un clip vidéo", "clip-a.mp4")
    upload(page, "Ajouter un clip vidéo", "clip-b.mp4")
    clips = page.get_by_test_id("video-clip")
    expect(clips).to_have_count(2)
    clips.nth(1).get_by_label("Transition").select_option("crossfade")
    upload(page, "Musique", "music.wav")
    expect(page.get_by_test_id("audio-clip")).to_have_count(1)
    page.get_by_role("button", name="Sous-titre").click()
    expect(page.get_by_test_id("tl-summary")).to_contain_text("Durée 4,5 s")
    expect(page.get_by_test_id("tl-summary")).to_contain_text("non enregistrées")
    page.get_by_role("button", name="Enregistrer").click()
    expect(page.get_by_test_id("tl-summary")).to_contain_text("révision 2")
    shot(page, "finalcut-1-timeline")

    # --- 2. Aperçu puis export
    page.get_by_role("button", name="Aperçu rapide").click()
    ex = page.get_by_test_id("export")
    expect(ex.first).to_contain_text("Terminée", timeout=90000)
    assert size(ex.first.locator("video")) == [720, 1280]
    page.get_by_role("button", name="Exporter").click()
    expect(ex).to_have_count(2)
    expect(ex.first).to_contain_text("Export final · révision 2 · Terminée · contrôle OK", timeout=120000)
    assert size(ex.first.locator("video")) == [1080, 1920]
    expect(ex.first.get_by_role("link", name="Télécharger")).to_be_visible()
    shot(page, "finalcut-2-export")
    page.get_by_role("button", name="Révisions").click()
    expect(page.get_by_role("dialog")).to_contain_text("Révision 2")
    expect(page.get_by_role("dialog")).to_contain_text("Révision 1")
    page.get_by_role("button", name="Fermer").click()

    # --- 3. Sound Lab
    page.goto(f"{BASE}/sound")
    page.get_by_role("tab", name="Bruitages").click()
    upload(page, "Importer un son (Bruitages)", "sfx.wav")
    expect(page.get_by_test_id("sound")).to_have_count(1)
    page.get_by_role("button", name="Choisir un son…").click()
    page.get_by_role("dialog").last.locator("input[type=file]").set_input_files(FX + "noisy.wav")
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)
    page.get_by_role("button", name="Nettoyer").click()
    expect(page.get_by_test_id("clean-job").first).to_contain_text("Terminée", timeout=60000)
    expect(page.get_by_test_id("clean-job").first.locator("audio")).to_have_count(1)
    shot(page, "finalcut-3-soundlab")

    # --- 4. Chrome PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pcp = pc.new_page()
    pcp.on("pageerror", lambda e: errors.append(str(e)))
    pcp.goto(f"{BASE}/final-cut")
    pcp.get_by_role("link", name="Épisode 1 — montage").click()
    expect(pcp.get_by_test_id("video-clip")).to_have_count(2)
    shot(pcp, "finalcut-4-pc")

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK finalcut — timeline (fondu, musique, sous-titre), aperçu 720p, export 1080 × 1920, révisions, Sound Lab ; vrai FFmpeg ; téléphone + PC")
