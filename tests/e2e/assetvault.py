"""
Test navigateur (phase 2b + finitions) : Asset Vault (favori, tags, collections, nouvelle version, doublon de version),
filtres ; épisode (titre et synopsis modifiés) ; storyboard PDF téléchargé et valide ; tableau de bord complété ;
pages chargées à la demande. Téléphone S26 puis Chrome PC. Aucune requête hors du serveur local, aucun fournisseur.
Usage : python3 tests/e2e/assetvault.py <url> <code_installation> [dossier_captures]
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


def api(page, method, url, body=None):
    return page.evaluate("""async ([m, u, b]) => { const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); return r.json(); }""", [method, url, body])


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True)
    page = ctx.new_page()
    errors, outside, chunks = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    host = urlparse(BASE).hostname
    page.on("request", lambda r: outside.append(r.url) if urlparse(r.url).hostname not in (host, None) and not r.url.startswith(("data:", "blob:")) else None)
    page.on("request", lambda r: chunks.append(r.url) if r.resource_type == "script" else None)

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    # Tableau de bord complété : compteurs réels, à zéro sans activité.
    for label in ["Productions en cours", "Productions terminées", "Générations en attente", "Traitements média en cours", "Montages"]:
        expect(page.get_by_text(label, exact=True)).to_be_visible()
    first_scripts = len(chunks)

    # --- 1. Asset Vault
    page.goto(f"{BASE}/assets")
    page.set_input_files("input[type=file]", [FX + "img.png", FX + "a.wav"])
    expect(page.locator("li.card")).to_have_count(2, timeout=20000)
    # Page chargée à la demande : un nouveau morceau de script a été téléchargé en arrivant sur l'Asset Vault.
    assert len(chunks) > first_scripts, "aucun chargement à la demande"

    page.get_by_role("button", name=re.compile("^Détails de img")).click()
    sheet = page.get_by_role("dialog")
    sheet.get_by_role("button", name="Mettre en favori").click()
    expect(sheet.get_by_role("button", name="Favori", exact=True)).to_be_visible()
    sheet.get_by_label("Nouveau tag").fill("  Lina ")
    sheet.get_by_role("button", name="Ajouter le tag").click()
    expect(sheet.get_by_label("Tags")).to_contain_text("lina")
    sheet.get_by_label("Nouvelle collection").fill("Épisode 1")
    sheet.get_by_role("button", name="Créer la collection").click()
    expect(sheet.get_by_role("checkbox", name=re.compile("Épisode 1"))).to_be_checked()
    sheet.get_by_label("Catégorie").select_option(label="Référence")
    with page.expect_file_chooser() as fc:
        sheet.get_by_role("button", name="Ajouter une nouvelle version").click()
    fc.value.set_files(FX + "face.png")
    expect(sheet.get_by_text("Version 2 ajoutée")).to_be_visible(timeout=15000)
    expect(sheet.get_by_test_id("asset-version")).to_have_count(2)
    with page.expect_file_chooser() as fc:
        sheet.get_by_role("button", name="Ajouter une nouvelle version").click()
    fc.value.set_files(FX + "face.png")
    expect(sheet.get_by_text("Identique à la version 2 : rien ajouté")).to_be_visible(timeout=15000)
    with page.expect_file_chooser() as fc:
        sheet.get_by_role("button", name="Ajouter une nouvelle version").click()
    fc.value.set_files(FX + "a.wav")
    expect(sheet.get_by_role("alert")).to_be_visible(timeout=15000)
    expect(sheet.get_by_test_id("asset-version")).to_have_count(2)
    # La version 1 reste téléchargeable telle quelle.
    with page.expect_download() as dl:
        sheet.get_by_label("Télécharger la version 1").click()
    assert open(dl.value.path(), "rb").read() == open(FX + "img.png", "rb").read(), "la version 1 a changé"
    shot(page, "2b-1-fiche")
    sheet.get_by_role("button", name="Fermer").click()

    # Filtres
    page.get_by_role("button", name="Favoris").click()
    expect(page.locator("li.card")).to_have_count(1)
    page.get_by_role("button", name="Favoris").click()
    expect(page.locator("li.card")).to_have_count(2)
    page.get_by_label("Filtrer par tag").select_option(label="lina (1)")
    expect(page.locator("li.card")).to_have_count(1)
    page.get_by_label("Filtrer par tag").select_option(value="")
    page.get_by_label("Filtrer par collection").select_option(label="Épisode 1 (1)")
    expect(page.locator("li.card")).to_have_count(1)
    shot(page, "2b-2-filtres")

    # --- 2. Épisode : titre et synopsis, storyboard PDF
    pr = api(page, "POST", "/api/projects", {"name": "Le Café du Coin"})["project"]["id"]
    se = api(page, "POST", f"/api/projects/{pr}/seasons", {"number": 1})["season"]["id"]
    ep = api(page, "POST", f"/api/seasons/{se}/episodes", {"number": 2, "title": "Brouillon"})["episode"]["id"]
    sq = api(page, "POST", f"/api/episodes/{ep}/sequences", {"title": "Ouverture"})["sequence"]["id"]
    sc = api(page, "POST", f"/api/sequences/{sq}/scenes", {"title": "Le comptoir"})["scene"]["id"]
    api(page, "POST", f"/api/scenes/{sc}/shots", {"title": "Plan large du café", "durationMs": 4000})
    page.goto(f"{BASE}/episodes/{ep}")
    page.get_by_role("button", name="Modifier le titre et le synopsis").click()
    d = page.get_by_role("dialog")
    d.get_by_label("Titre").fill("La rencontre")
    d.get_by_label("Synopsis").fill("Lina croise Sami au comptoir.")
    d.get_by_role("button", name="Enregistrer").click()
    expect(page.get_by_role("heading", level=1)).to_have_text("S1E2 · La rencontre")
    expect(page.get_by_text("Lina croise Sami au comptoir.")).to_be_visible()
    with page.expect_download() as dl:
        page.get_by_role("link", name="Exporter (PDF)").click()
    assert dl.value.suggested_filename == "storyboard-ep2.pdf"
    data = open(dl.value.path(), "rb").read()
    assert data[:5] == b"%PDF-" and len(data) > 1000, "PDF invalide"
    shot(page, "2b-3-episode")

    # --- 3. Chrome PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pg = pc.new_page()
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(f"{BASE}/assets")
    expect(pg.locator("li.card")).to_have_count(2)
    pg.get_by_role("button", name=re.compile("^Détails de img")).click()
    expect(pg.get_by_role("dialog").get_by_test_id("asset-version")).to_have_count(2)
    expect(pg.get_by_role("dialog").get_by_label("Tags")).to_contain_text("lina")
    shot(pg, "2b-4-pc")
    pg.goto(f"{BASE}/")
    expect(pg.get_by_text("Montages", exact=True)).to_be_visible()

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK assetvault — favori, tags, collections, nouvelle version (doublon et mauvais type refusés, v1 intacte), filtres ; épisode modifié ; storyboard PDF ; tableau de bord ; pages à la demande ; téléphone + PC")
