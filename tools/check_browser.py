"""使用本机 Chrome 验证两份离线页面，运行前安装 playwright。"""
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
shots = root / "shots"
shots.mkdir(exist_ok=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    for mode, width, height, query, name in [
        ("index", 1440, 900, "t=0", "opening"),
        ("index", 1440, 900, "t=300", "river"),
        ("index", 390, 844, "t=600", "deep"),
        ("storm", 390, 844, "level=0.48", "mobile"),
        ("storm", 1440, 900, "t=36", "tear"),
        ("storm", 1440, 900, "t=62", "end"),
    ]:
        page.set_viewport_size(dict(width=width, height=height))
        page.goto((root / (mode+".html")).as_uri()+"?still=1&"+query)
        page.wait_for_function("window.__rainEngine && document.fonts.status==='loaded'")
        page.wait_for_timeout(1050)
        state = page.evaluate("__rainEngine.state()")
        print(name, state["level"], state["tear"])
        assert page.evaluate("scene.clientWidth===innerWidth && scene.clientHeight===innerHeight")
        assert page.locator("#sound").is_visible() == (mode=="storm")
        assert page.evaluate("document.fonts.check('20px PoemKai')")
        page.screenshot(path=shots/(name+".png"))
        if width < 500:
            page.mouse.move(180,350)
            page.mouse.wheel(0,600)
            page.wait_for_function("scrollY > 100", timeout=3000)
        if name=="mobile":
            assert abs(state["level"]-.48)<1e-6 and state["tear"]==0
            page.click("#sound")
            assert page.locator("#sound").get_attribute("aria-pressed")=="true"
            page.click("#sound")
        if name=="deep": assert state["level"]==1
        if name=="tear": assert state["tear"]==.5
        if name=="end": assert state["tear"]==1
    page.click("#alt")
    page.wait_for_function("window.__rainEngine && __rainEngine.state().t>0.2")
    assert page.evaluate("__rainEngine.state().mode")=="calm"
    assert not errors, errors
    browser.close()
