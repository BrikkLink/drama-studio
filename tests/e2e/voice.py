"""
Test navigateur (phase 4.6) : fiche vocale versionnée + génération de voix, moteurs Kokoro / Piper servis par un
FAUX exécutable (dev-stack.sh). Aucun modèle vocal réel, aucun réseau, aucun clonage.
Parcours (S26) : voix du personnage → version Kokoro (licence affichée, seul le débit proposé) → validation (en service)
→ version Piper (débit + variation, avertissement AGPL) validée SANS mise en service → génération : la version en
service est utilisée → résultat audio. Puis Chrome PC : fiche vocale et moteurs locaux visibles.
Usage : python3 tests/e2e/voice.py <url> <code_installation> [dossier_captures]
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


SEED = """async () => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  const char = (await j('POST', '/api/characters', { name: 'Yasmine' })).character.id;
  const tpl = (await j('POST', '/api/prompts', { name: 'Réplique', category: 'dialogue', body: '{{input.replique}}', compatibleModels: ['kokoro/kokoro-82m-v1.0', 'piper/piper-1'] })).template.id;
  return { char, tpl };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())

    page.goto(BASE)
    page.fill("#setupCode", CODE)
    page.fill("#displayName", "Kuros")
    page.fill("#email", "kuros@example.com")
    page.fill("#password", "un-mot-de-passe-solide")
    page.click("button:has-text('Créer le compte')")
    page.click("text=Plus tard")
    expect(page.get_by_text("Salut Kuros")).to_be_visible()
    seed = page.evaluate(SEED)

    # --- 1. Voix du personnage (fiche)
    page.goto(f"{BASE}/characters/{seed['char']}")
    page.get_by_role("button", name="Voix", exact=True).click()
    page.get_by_role("button", name="Associer une voix").click()
    page.get_by_label("Nom de la voix").fill("Voix de Yasmine")
    page.get_by_role("button", name="Enregistrer").click()
    vv = page.get_by_test_id("voice-versions")
    expect(vv).to_contain_text("Aucune version validée")

    # --- 2. Version Kokoro : licence de la VOIX affichée (à confirmer), seul le débit est proposé
    vv.get_by_role("button", name="Nouvelle version").click()
    form = page.get_by_test_id("voice-version-form")
    form.get_by_label("Moteur vocal").select_option("kokoro/kokoro-82m-v1.0")
    form.get_by_label("Voix").select_option("ff_siwis")
    lic = page.get_by_test_id("voice-license-detail")
    expect(lic).to_contain_text("CC-BY-4.0 (à confirmer)")
    expect(lic).to_contain_text("SIWIS")
    expect(form.get_by_label("Débit")).to_be_visible()
    expect(form.get_by_label("Variation")).to_have_count(0)
    expect(page.get_by_test_id("voice-unsupported")).to_contain_text("émotions")
    expect(page.get_by_test_id("voice-unsupported")).to_contain_text("mélange de voix")
    shot(page, "voice-1-version-kokoro")
    form.get_by_role("button", name="Créer la version (brouillon)").click()
    expect(vv.get_by_test_id("voice-version")).to_have_count(1)
    vv.get_by_role("button", name="Valider…").click()
    vv.get_by_test_id("voice-validate").get_by_role("button", name="Valider").click()
    expect(page.get_by_test_id("voice-current")).to_contain_text("version 1")
    expect(page.get_by_test_id("voice-current")).to_contain_text("ff_siwis")
    shot(page, "voice-2-en-service")

    # --- 3. Version Piper : débit + variation, avertissement AGPL ; validée SANS mise en service
    vv.get_by_role("button", name="Nouvelle version").click()
    form = page.get_by_test_id("voice-version-form")
    form.get_by_label("Moteur vocal").select_option("piper/piper-1")
    form.get_by_label("Voix").select_option("fr_FR-tom-medium")
    expect(page.get_by_test_id("voice-license-detail")).to_contain_text("AGPL")
    expect(form.get_by_label("Variation")).to_be_visible()
    form.get_by_role("button", name="Créer la version (brouillon)").click()
    expect(vv.get_by_test_id("voice-version")).to_have_count(2)
    vv.get_by_role("button", name="Valider…").click()
    vv.get_by_test_id("voice-validate").get_by_role("button", name="Valider sans la mettre en service").click()
    expect(page.get_by_test_id("voice-current")).to_contain_text("version 1")  # la voix en service n'a pas changé
    expect(vv.get_by_role("button", name="Mettre en service", exact=True)).to_be_visible()
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"
    shot(page, "voice-3-deux-versions")

    # --- 4. Voix validée : ses réglages ne se modifient plus
    page.get_by_role("button", name="Modifier Voix de Yasmine").click()
    expect(page.get_by_test_id("voice-locked")).to_be_visible()
    page.keyboard.press("Escape")

    # --- 5. Génération : la version EN SERVICE (v1, Kokoro) est utilisée
    page.goto(f"{BASE}/prompts/{seed['tpl']}")
    page.get_by_role("tab", name="Aperçu").click()
    page.get_by_label("Personnage").select_option(label="Yasmine")
    page.get_by_label("Saisie : replique").fill("Bonjour, je m'appelle Yasmine.")
    page.get_by_label("Modèle").select_option("kokoro/kokoro-82m-v1.0")
    page.get_by_role("button", name="Voir le prompt final").click()
    expect(page.get_by_test_id("preview-status")).to_contain_text("Prompt complet")
    picker = page.get_by_test_id("voice-picker")
    expect(page.get_by_role("button", name="Lancer la génération…")).to_be_disabled()
    picker.get_by_label("Voix du personnage").select_option(label="Voix de Yasmine — version en service (v1)")
    page.get_by_role("button", name="Lancer la génération…").click()
    panel = page.get_by_test_id("launch-panel")
    expect(panel).to_contain_text("0,00")
    shot(page, "voice-4-lancement")
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=20000)
    expect(page.get_by_test_id("voice-summary")).to_contain_text("version 1 · ff_siwis · fr-FR")
    expect(page.get_by_test_id("generation-result").locator("audio")).to_be_visible()
    shot(page, "voice-5-resultat")

    # --- 6. Chrome PC : fiche vocale et moteurs locaux
    desk = browser.new_context(viewport={"width": 1366, "height": 900}, storage_state=ctx.storage_state())
    dp = desk.new_page()
    dp.on("pageerror", lambda e: errors.append(str(e)))
    dp.goto(f"{BASE}/characters/{seed['char']}")
    dp.get_by_role("button", name="Voix", exact=True).click()
    expect(dp.get_by_test_id("voice-version")).to_have_count(2)
    expect(dp.get_by_test_id("voice-license").first).to_contain_text("Licence")
    shot(dp, "voice-6-pc-fiche")
    dp.goto(BASE + "/settings/providers")
    expect(dp.locator("section[aria-label='Kokoro-82M (local)']").get_by_test_id("provider-local")).to_be_visible()
    expect(dp.locator("section[aria-label='Piper (local)']").get_by_test_id("provider-status")).to_have_text("Moteur local")
    expect(dp.locator("section[aria-label='Kokoro-82M (local)']").locator("input[name=apiKey]")).to_have_count(0)
    shot(dp, "voice-7-pc-moteurs")

    assert not errors, errors
    print("OK — voix : fiche versionnée, licences, réglages déclarés, version en service utilisée ; téléphone + PC ; faux exécutable, aucun modèle réel")
    browser.close()
