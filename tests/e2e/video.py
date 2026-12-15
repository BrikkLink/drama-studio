"""
Test navigateur (phase 4.5) : vidéo PixVerse contre un FAUX SERVEUR LOCAL (dev-stack.sh avec E2E_REAL_FAKES=1, garde réseau).
Clé de test inventée : aucune clé réelle, aucun appel réel, aucun crédit.
Parcours (S26) : clé PixVerse, faits confirmés / hypothèses ; vidéo VERTICALE 9:16 depuis le texte (tâche longue suivie
jusqu'au bout) ; HORIZONTALE 16:9 ; vidéo depuis l'image de référence VALIDÉE du personnage (format suivant l'image).
Puis la même application sur Chrome PC.
Usage : python3 tests/e2e/video.py <url> <code_installation> [dossier_captures]
"""
import sys
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
PV_KEY = "pvok_test_key_abcdefghijklmnop"
# Petite image PNG valide (32×32) servant de référence du personnage
PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAKklEQVR4nGPocFaiKWIYtWDUglELRi0YtWDUglELRi0YtWDUglELhooFADUKtC7myQYnAAAAAElFTkSuQmCC"


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


SEED = """async (png) => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  const char = (await j('POST', '/api/characters', { name: 'Yasmine', identityPrompt: 'yeux verts' })).character.id;
  const tpl = (await j('POST', '/api/prompts', { name: 'Plan vidéo', category: 'walk',
    body: 'Plan de {{character.name}}, {{character.identity_prompt}}. {{input.action}}', compatibleModels: ['pixverse/v6'] })).template.id;
  return { char, tpl };
}"""

ADD_REF = """async ({ char, png }) => {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const form = new FormData(); form.append('file', new Blob([bytes], { type: 'image/png' }), 'face.png');
  const up = await (await fetch('/api/assets', { method: 'POST', body: form })).json();
  const ref = await (await fetch(`/api/characters/${char}/references`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'front', assetId: up.asset.id, isPriority: true }) })).json();
  const v = await (await fetch(`/api/references/${ref.reference.id}/versions/${ref.version.id}/validate`, { method: 'POST' })).json();
  return v.version.status;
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
    seed = page.evaluate(SEED, PNG_B64)

    # --- 1. Clé PixVerse ; faits confirmés et hypothèses affichés séparément
    page.goto(BASE + "/settings/providers")
    pv = page.locator("section[aria-label='PixVerse']")
    expect(pv.get_by_text("Pas de protection contre les doublons")).to_be_visible()
    pv.get_by_test_id("provider-capabilities").locator("summary").click()
    expect(pv.get_by_text("Confirmé par la documentation officielle")).to_be_visible()
    expect(pv.get_by_text("Hypothèses (non confirmées)")).to_be_visible()
    expect(pv.get_by_test_id("evidence-assumption").first).to_contain_text("pixverse.ai")
    pv.locator("input[name=apiKey]").fill(PV_KEY)
    pv.get_by_role("button", name="Enregistrer la clé").click()
    expect(pv.get_by_test_id("provider-status")).to_have_text("Actif")
    shot(page, "video-1-pixverse")

    def prepare(action):
        page.goto(f"{BASE}/prompts/{seed['tpl']}")
        page.get_by_role("tab", name="Aperçu").click()
        page.get_by_label("Personnage").select_option(label="Yasmine")
        page.get_by_label("Saisie : action").fill(action)
        page.get_by_label("Modèle").select_option("pixverse/v6")
        page.get_by_role("button", name="Voir le prompt final").click()
        expect(page.get_by_test_id("preview-status")).to_contain_text("Prompt complet")
        expect(page.get_by_test_id("video-options")).to_be_visible()

    def launch_and_wait():
        page.get_by_role("button", name="Lancer la génération…").click()
        panel = page.get_by_test_id("launch-panel")
        expect(panel).to_contain_text("Fournisseur réel")
        expect(panel).to_contain_text("$")
        return panel

    # --- 2. Vidéo VERTICALE 9:16, texte seul, 5 s, 720p (tâche suivie jusqu'au bout)
    prepare("elle traverse le marché")
    page.get_by_label("Départ").select_option("text")
    page.get_by_label("Format").select_option("9:16")
    page.get_by_label("Durée").select_option("5")
    page.get_by_label("Résolution").select_option("720p")
    panel = launch_and_wait()
    expect(panel).to_contain_text("0,225")  # 9 crédits/s × 5 s ÷ 200 = 0,225 $
    shot(page, "video-2-options")
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=30000)
    expect(page.get_by_test_id("generation-result").locator("video")).to_be_visible()
    expect(page.get_by_test_id("video-summary")).to_contain_text("9:16 · 5 s · 720p · depuis le texte")
    expect(page.get_by_test_id("actual-cost")).to_contain_text("$")
    shot(page, "video-3-verticale")

    # --- 3. Vidéo HORIZONTALE 16:9, 3 s, 1080p ; le changement d'option réestime le coût
    prepare("plan large de la rue")
    page.get_by_label("Départ").select_option("text")
    panel = launch_and_wait()
    page.get_by_label("Format").select_option("16:9")
    page.get_by_label("Durée").select_option("3")
    page.get_by_label("Résolution").select_option("1080p")
    expect(panel).to_contain_text("0,27")  # 18 × 3 ÷ 200
    panel.get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=30000)
    expect(page.get_by_test_id("video-summary")).to_contain_text("16:9 · 3 s · 1080p")

    # --- 4. Depuis l'image de référence VALIDÉE du personnage : format imposé par l'image, référence intacte
    assert page.evaluate(ADD_REF, {"char": seed["char"], "png": PNG_B64}) == "validated"
    prepare("elle sourit")
    page.get_by_label("Départ").select_option("image")
    expect(page.get_by_label("Format")).to_be_disabled()
    launch_and_wait()
    expect(page.get_by_test_id("video-start")).to_contain_text("Image de départ")
    expect(page.get_by_test_id("video-start")).to_contain_text("jamais modifiée")
    shot(page, "video-4-image")
    page.get_by_test_id("launch-panel").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Terminé", timeout=30000)
    expect(page.get_by_test_id("video-summary")).to_contain_text("depuis une image de référence")
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"
    # la référence est toujours validée, toujours la même
    status = page.evaluate(f"async () => (await (await fetch('/api/characters/{seed['char']}')).json()).references.find(r => r.kind === 'front').versions.map(v => v.status)")
    assert status == ["validated"], status

    # --- 4 bis (phase 4.5 bis). Annulation pendant la génération : PixVerse ne sait pas annuler → suivi arrêté,
    #     observation, puis « terminée malgré l'annulation » (coût dû, vidéo gardée en brouillon).
    prepare("longue scène #polls:10")
    page.get_by_label("Départ").select_option("text")
    page.get_by_label("Durée").select_option("1")
    launch_and_wait()
    page.get_by_test_id("launch-panel").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("En cours", timeout=15000)
    page.get_by_role("button", name="Annuler").click()
    expect(page.get_by_test_id("cancel-state")).to_contain_text("observée", timeout=15000)
    shot(page, "video-6-annulee-observee")
    expect(page.get_by_test_id("cancel-state")).to_contain_text("malgré l'annulation", timeout=30000)
    expect(page.get_by_test_id("generation-result").locator("video")).to_be_visible()
    expect(page.get_by_test_id("actual-cost")).to_contain_text("$")
    shot(page, "video-7-terminee-malgre")

    # --- 4 ter. Refus de modération après débit : remboursement « inconnu » (rien déduit), puis constaté à la main.
    prepare("refus #moderation")
    page.get_by_label("Départ").select_option("text")
    page.get_by_label("Durée").select_option("1")
    launch_and_wait()
    page.get_by_test_id("launch-panel").get_by_role("button", name="Confirmer").click()
    page.wait_for_url(f"{BASE}/production/**")
    expect(page.get_by_test_id("generation-status")).to_have_text("Échoué", timeout=30000)
    row = page.get_by_test_id("refund-row")
    expect(row.get_by_test_id("refund-status")).to_contain_text("Remboursement inconnu")
    expect(row).to_contain_text("Coût net 0,045")
    shot(page, "video-8-remboursement-inconnu")
    row.get_by_role("button", name="Remboursement constaté…").click()
    row.get_by_label("Montant remboursé").fill("0,045")
    row.get_by_role("button", name="Enregistrer").click()
    expect(row.get_by_test_id("refund-status")).to_contain_text("Remboursement confirmé")
    expect(row).to_contain_text("Coût net 0,00")
    expect(row.get_by_role("button", name="Aucun remboursement")).to_have_count(0)  # état final
    assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "débordement horizontal"
    shot(page, "video-9-remboursement-confirme")

    # --- 5. Même application sur Chrome PC
    desk = browser.new_context(viewport={"width": 1366, "height": 900}, storage_state=ctx.storage_state())
    dp = desk.new_page()
    dp.on("pageerror", lambda e: errors.append(str(e)))
    dp.goto(BASE + "/production")
    expect(dp.get_by_test_id("generation-list").locator("li")).to_have_count(5)
    dp.get_by_test_id("generation-list").locator("li").first.click()  # la plus récente : refus de modération remboursé
    expect(dp.get_by_test_id("refund-row").get_by_test_id("refund-status")).to_contain_text("Remboursement confirmé")
    shot(dp, "video-5-pc")
    # Réglages → coûts : le net tient compte du remboursement CONFIRMÉ seulement.
    dp.goto(BASE + "/settings")
    expect(dp.get_by_test_id("cost-summary")).to_contain_text("remboursé (confirmé)")
    shot(dp, "video-10-pc-couts")

    assert not errors, errors
    print("OK — vidéo PixVerse (faux serveur local) : 9:16, 16:9, image de référence, annulation observée, remboursement ; téléphone + PC ; aucun appel réel")
    browser.close()
