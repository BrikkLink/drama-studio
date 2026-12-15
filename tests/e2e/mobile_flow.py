"""
Test de bout en bout dans un vrai navigateur (Chromium) au format téléphone.
Couvre : code d'installation, création du compte, empreinte (authentificateur virtuel WebAuthn),
projet, import de médias, menu, puis reconnexion par empreinte depuis une session neuve.

Usage : python3 tests/e2e/mobile_flow.py http://localhost:4173 <code_installation> <dossier_fixtures> [dossier_captures]
La base doit être vide (première ouverture).
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE, FX = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/") + "/"
SHOTS = (sys.argv[4].rstrip("/") + "/") if len(sys.argv) > 4 else None


def shot(page, name, full=False):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=full)


def add_virtual_authenticator(page):
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    res = cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
        "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True,
    }})
    return cdp, res["authenticatorId"]


with sync_playwright() as p:
    browser = p.chromium.launch()
    # ignore_https_errors : uniquement pour le certificat interne de Caddy en test local (https://localhost).
    # Ne pas s'en servir pour juger le certificat public de la production.
    ctx = browser.new_context(ignore_https_errors=True, viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    cdp, auth_id = add_virtual_authenticator(page)

    page.goto(BASE)
    expect(page.get_by_text("Première ouverture")).to_be_visible()
    shot(page, "1-installation")
    page.fill("#setupCode", "mauvais-code")
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    expect(page.get_by_role("alert")).to_contain_text("Code d'installation incorrect")
    page.fill("#setupCode", CODE)
    page.click("button:has-text('Créer le compte')")

    expect(page.get_by_text("Compte créé")).to_be_visible()
    shot(page, "2-empreinte")
    page.click("button:has-text(\"Activer l'empreinte\")")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    creds = cdp.send("WebAuthn.getCredentials", {"authenticatorId": auth_id})["credentials"]
    assert len(creds) == 1 and creds[0]["isResidentCredential"], creds
    page.wait_for_timeout(500)
    shot(page, "3-dashboard", full=True)

    page.click("text=Nouveau projet")
    page.fill("#name", "Saison 1 — Koekelberg")
    page.click("button:has-text('Créer')")
    expect(page.locator("h2", has_text="Saison 1")).to_be_visible()

    page.locator("nav.fixed").get_by_text("Asset Vault").click()
    page.set_input_files("input[type=file]", [FX + "img.png", FX + "a.wav", FX + "v.mp4", FX + "fake.png", FX + "img.png"])
    expect(page.get_by_text("Doublon")).to_be_visible(timeout=20000)
    expect(page.get_by_text("Refusé")).to_be_visible()
    expect(page.locator("li.card")).to_have_count(3)
    # Les prévisualisations se chargent vraiment (image décodée).
    page.wait_for_function("() => [...document.querySelectorAll('li.card img')].every(i => i.complete && i.naturalWidth > 0)")
    shot(page, "4-assets", full=True)

    page.locator("nav.fixed").get_by_text("Plus").click()
    page.locator(".rounded-t-3xl").get_by_text("Réglages").click()
    expect(page.get_by_text("Ajoutée le")).to_be_visible()
    shot(page, "5-reglages")

    # Nouvelle session (cookies vides) sur le même téléphone : connexion par empreinte uniquement.
    ctx.clear_cookies()
    page.goto(BASE)
    expect(page.get_by_text("Content de te revoir")).to_be_visible()
    shot(page, "6-connexion")
    page.click("button:has-text(\"Entrer avec l'empreinte\")")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    stats = page.get_by_test_id("stats")
    expect(stats.locator("[data-stat]", has_text="Projets")).to_contain_text("1")
    expect(stats.locator("[data-stat]", has_text="Ressources")).to_contain_text("3")

    assert not errors, errors
    print("OK — parcours complet validé")
    browser.close()
