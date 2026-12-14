"""
Test navigateur (phase 4.9) : worker média, VRAI FFmpeg local sur de petits fichiers de test. Aucun réseau, aucun crédit.
Parcours S26 : Production Room → Worker média → contrôle technique (format non respecté détecté) → assemblage 9:16
de deux clips → rendu final 1080 × 1920 avec sous-titre → pose d'une réplique sur une vidéo muette ; chaque résultat
est lu par le navigateur (dimensions réelles). Puis Chrome PC. Aucune requête hors du serveur local.
Usage : python3 tests/e2e/media.py <url> <code_installation> [dossier_captures]
"""
import os
import re
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
FX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../apps/backend/test/fixtures/")


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


def pick(page, button_label, upload=None, vault=None):
    page.get_by_role("button", name=button_label).first.click()
    dlg = page.get_by_role("dialog").last
    if upload:
        dlg.locator("input[type=file]").set_input_files(FX + upload)
    else:
        dlg.get_by_role("button", name="Depuis l'Asset Vault").click()
        dlg.get_by_title(re.compile(re.escape(vault.rsplit(".", 1)[0]))).first.click()
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)


def size_of(page, idx=0):
    v = page.get_by_test_id("media-job").nth(idx).locator("video")
    v.evaluate("v => v.readyState >= 1 ? null : new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }))")
    return v.evaluate("v => [v.videoWidth, v.videoHeight]")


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

    page.goto(f"{BASE}/production")
    page.get_by_role("link", name="Worker média").click()
    expect(page.get_by_role("heading", name="Worker média")).to_be_visible()
    expect(page.get_by_text("FFmpeg en local")).to_be_visible()
    jobs = page.get_by_test_id("media-job")

    # --- 1. Contrôle technique : une vidéo 16:9 contrôlée « 9:16 » → anomalie relevée
    pick(page, "Choisir une vidéo…", upload="clip-a.mp4")
    page.get_by_label("Format attendu").select_option("9:16")
    page.get_by_role("button", name="Lancer : Contrôle technique").click()
    expect(jobs.first).to_contain_text("Terminée · anomalies", timeout=30000)
    jobs.first.get_by_role("button", name="Voir le contrôle technique").click()
    expect(jobs.first.get_by_test_id("qc")).to_contain_text("pas du 9:16")
    expect(jobs.first.get_by_test_id("qc")).to_contain_text("Décodage complet sans erreur")
    shot(page, "media-1-controle")

    # --- 2. Assemblage vertical 720p de deux clips
    page.get_by_role("radio", name="Assemblage").click()
    pick(page, "Choisir une vidéo…", vault="clip-a.mp4")
    pick(page, "Choisir une vidéo…", upload="clip-b.mp4")
    expect(page.get_by_test_id("clip")).to_have_count(2)
    page.get_by_label("Résolution").select_option("720")
    page.get_by_role("button", name="Lancer : Assemblage").click()
    expect(jobs.first).to_contain_text("Assemblage · Terminée · contrôle OK", timeout=60000)
    expect(jobs.first).to_contain_text("silence ajouté")
    assert size_of(page) == [720, 1280], size_of(page)
    shot(page, "media-2-assemblage")

    # --- 3. Rendu final 1080 × 1920 avec un sous-titre incrusté (critère 14)
    page.get_by_role("radio", name="Rendu final").click()
    pick(page, "Choisir une vidéo…", vault="clip-a.mp4")
    page.get_by_role("button", name="Sous-titre").click()
    page.get_by_label("Texte du sous-titre").fill("Tu es encore en retard.")
    page.get_by_role("button", name="Lancer : Rendu final").click()
    expect(jobs.first).to_contain_text("Rendu final · Terminée · contrôle OK", timeout=90000)
    assert size_of(page) == [1080, 1920], size_of(page)

    # --- 4. Pose d'une réplique sur une vidéo muette
    page.get_by_role("radio", name="Pose des répliques").click()
    pick(page, "Choisir une vidéo…", vault="clip-b.mp4")
    pick(page, "Choisir un audio…", upload="a.wav")
    page.get_by_label("Placée à (s)").fill("0,5")
    page.get_by_role("button", name="Lancer : Pose des répliques").click()
    expect(jobs.first).to_contain_text("Pose des répliques · Terminée · contrôle OK", timeout=60000)
    expect(jobs).to_have_count(4)
    shot(page, "media-3-taches")

    # --- 5. Chrome PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pcp = pc.new_page()
    pcp.on("pageerror", lambda e: errors.append(str(e)))
    pcp.goto(f"{BASE}/production/media")
    expect(pcp.get_by_test_id("media-job")).to_have_count(4)
    expect(pcp.get_by_role("radio", name="Rendu final")).to_be_visible()
    shot(pcp, "media-4-pc")

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK media — worker média : contrôle, assemblage 9:16, rendu 1080 × 1920 sous-titré, pose de réplique ; vrai FFmpeg local ; téléphone + PC")
