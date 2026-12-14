"""
Test navigateur (phase 4.10) : production d'une scène de bout en bout, vrai FFmpeg local, aucun fournisseur.
Parcours S26 : épisode → « Produire la scène » → plan présenté (coût 0 €) → confirmation → vidéos et voix fournies
et validées → pose des voix → assemblage → rendu final 1080 × 1920 sous-titré → export validé (production terminée,
téléchargement) → refaire UNIQUEMENT la vidéo du plan 2 (le plan 1 reste validé). Puis Chrome PC.
Usage : python3 tests/e2e/production.py <url> <code_installation> [dossier_captures]
"""
import os
import re
import sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

BASE, CODE = sys.argv[1], sys.argv[2]
SHOTS = (sys.argv[3].rstrip("/") + "/") if len(sys.argv) > 3 else None
FX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../apps/backend/test/fixtures/")

SEED = """async () => {
  const j = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(url + ' ' + r.status + ' ' + await r.text());
    return r.json();
  };
  const project = (await j('POST', '/api/projects', { name: 'Le Café du Coin' })).project.id;
  const season = (await j('POST', `/api/projects/${project}/seasons`, { number: 1 })).season.id;
  const episode = (await j('POST', `/api/seasons/${season}/episodes`, { number: 1, title: 'Retard' })).episode.id;
  const lina = (await j('POST', '/api/characters', { name: 'Lina' })).character.id;
  await j('POST', `/api/characters/${lina}/projects`, { projectId: project });
  const seq = (await j('POST', `/api/episodes/${episode}/sequences`, { title: 'Ouverture' })).sequence.id;
  const scene = (await j('POST', `/api/sequences/${seq}/scenes`, { title: 'Le café' })).scene.id;
  await j('POST', `/api/scenes/${scene}/characters`, { characterId: lina });
  const s1 = (await j('POST', `/api/scenes/${scene}/shots`, { title: 'Dialogue', durationMs: 3000 })).shot.id;
  await j('POST', `/api/shots/${s1}/characters`, { characterId: lina, screenPosition: 'center' });
  await j('POST', `/api/shots/${s1}/beats`, { kind: 'line', characterId: lina, line: { text: 'Tu es encore en retard.', lipSync: 'voice_over' } });
  const s2 = (await j('POST', `/api/scenes/${scene}/shots`, { title: 'Silence', durationMs: 2000 })).shot.id;
  await j('POST', `/api/shots/${s2}/characters`, { characterId: lina, screenPosition: 'center' });
  return { episode, scene };
}"""


def shot(page, name):
    if SHOTS:
        page.screenshot(path=f"{SHOTS}{name}.png", full_page=True)


def task(page, label):
    return page.get_by_test_id("task").filter(has=page.get_by_text(label, exact=True))


def provide(page, label, upload=None, vault=None):
    t = task(page, label)
    t.get_by_role("button", name=re.compile("Fournir|Remplacer")).click()
    dlg = page.get_by_role("dialog").last
    if upload:
        dlg.locator("input[type=file]").set_input_files(FX + upload)
    else:
        dlg.get_by_role("button", name="Depuis l'Asset Vault").click()
        dlg.get_by_title(re.compile(vault)).first.click()
    expect(page.get_by_role("dialog")).to_have_count(0, timeout=15000)
    expect(t).to_contain_text("À valider", timeout=15000)
    t.get_by_role("button", name="Valider").click()
    expect(t).to_contain_text("Validée", timeout=15000)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors, outside = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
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
    seed = page.evaluate(SEED)

    # --- 1. Plan présenté puis confirmé
    page.goto(f"{BASE}/episodes/{seed['episode']}")
    page.get_by_role("link", name="Produire la scène « Le café »").click()
    plan = page.locator("section[aria-labelledby='plan-title']")
    expect(plan).to_contain_text("Plan de production (6 étapes, 2 plans)")
    expect(plan).to_contain_text("sans fichier audio")
    expect(plan).to_contain_text("0 €")
    shot(page, "production-1-plan")
    plan.get_by_role("button", name="Confirmer et lancer la production").click()
    expect(page.get_by_test_id("production-status")).to_have_text("En production")
    expect(task(page, "Plan 1 — vidéo")).to_contain_text("À fournir", timeout=15000)

    # --- 2. Fichiers fournis et validés
    provide(page, "Plan 1 — vidéo", upload="clip-a.mp4")
    provide(page, "Plan 1 — voix de Lina", upload="a.wav")
    provide(page, "Plan 2 — vidéo", upload="clip-b.mp4")

    # --- 3. Pose des voix, assemblage, rendu final
    mix = task(page, "Plan 1 — pose des voix")
    expect(mix).to_contain_text("À valider", timeout=60000)
    mix.get_by_role("button", name="Valider").click()
    asm = task(page, "Assemblage de la scène")
    expect(asm).to_contain_text("À valider", timeout=60000)
    asm.get_by_role("button", name="Valider").click()
    render = task(page, "Rendu final (export)")
    expect(render).to_contain_text("À valider", timeout=90000)
    v = render.locator("video")
    v.evaluate("v => v.readyState >= 1 ? null : new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }))")
    assert v.evaluate("v => [v.videoWidth, v.videoHeight]") == [1080, 1920]
    shot(page, "production-2-rendu")
    render.get_by_role("button", name="Valider l'export").click()
    expect(page.get_by_test_id("production-status")).to_have_text("Terminée", timeout=15000)
    expect(render.get_by_role("link", name="Télécharger la vidéo")).to_be_visible()

    # --- 4. Refaire uniquement la vidéo du plan 2
    provide(page, "Plan 2 — vidéo", vault="clip-a")
    expect(page.get_by_test_id("production-status")).to_have_text("En production")
    expect(task(page, "Plan 1 — pose des voix")).to_contain_text("Validée")
    expect(task(page, "Plan 1 — pose des voix")).not_to_contain_text("à refaire")
    expect(task(page, "Assemblage de la scène")).to_contain_text("À valider", timeout=60000)
    expect(task(page, "Plan 2 — vidéo")).to_contain_text("1 version(s) précédente(s) conservée(s)")
    shot(page, "production-3-refaire")

    # --- 5. Chrome PC
    pc = browser.new_context(viewport={"width": 1440, "height": 900}, storage_state=ctx.storage_state())
    pcp = pc.new_page()
    pcp.on("pageerror", lambda e: errors.append(str(e)))
    pcp.goto(f"{BASE}/scenes/{seed['scene']}/production")
    expect(pcp.get_by_test_id("task")).to_have_count(6)
    shot(pcp, "production-4-pc")

    assert not errors, errors
    assert not outside, outside
    browser.close()
    print("OK production — scène produite de bout en bout (plan confirmé, validations, rendu 1080 × 1920, export), un seul plan refait ; téléphone + PC")
