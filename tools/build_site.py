"""把字体与脚本内联进模板，产出自包含的单文件网页。"""
import base64
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"

# 两个版本共用一套引擎与模板
VARIANTS = [
    {
        "file": "index.html",
        "mode": "calm",
        "alt_file": "storm.html",
        "alt_label": "狂风骤雨版",
        "audio": False,
    },
    {
        "file": "storm.html",
        "mode": "storm",
        "alt_file": "index.html",
        "alt_label": "细雨沉沦版",
        "audio": True,
    },
]


def main() -> int:
    template = (SRC / "page.html").read_text(encoding="utf-8")
    poems_js = (SRC / "poems.js").read_text(encoding="utf-8")
    scene_js = (SRC / "scene.js").read_text(encoding="utf-8")
    audio_js = (SRC / "audio.js").read_text(encoding="utf-8")
    poem_font = base64.b64encode((SRC / "fonts" / "poem.woff2").read_bytes()).decode("ascii")
    title_font = base64.b64encode((SRC / "fonts" / "title.woff2").read_bytes()).decode("ascii")

    def render(variant: dict) -> str:
        html = template
        html = html.replace("__FONT_POEM__", poem_font)
        html = html.replace("__FONT_TITLE__", title_font)
        html = html.replace("__POEMS_JS__", poems_js)
        html = html.replace("__SCENE_JS__", scene_js)
        html = html.replace("__AUDIO_JS__", audio_js if variant["audio"] else "")
        html = html.replace("__MODE__", variant["mode"])
        html = html.replace("__ALT_HREF__", variant["alt_file"])
        html = html.replace("__ALT_LABEL__", variant["alt_label"])
        for token in [
            "__FONT_POEM__", "__FONT_TITLE__", "__POEMS_JS__", "__SCENE_JS__",
            "__AUDIO_JS__", "__MODE__", "__ALT_HREF__", "__ALT_LABEL__",
        ]:
            assert token not in html, f"unreplaced placeholder: {token}"
        return html

    for variant in VARIANTS:
        target = ROOT / variant["file"]
        data = render(variant).encode("utf-8")
        if "--check" in sys.argv:
            if not target.exists() or target.read_bytes().replace(b"\r\n", b"\n") != data:
                raise SystemExit(f"{target.name} 需要重新构建")
        else:
            target.write_bytes(data)
        print(target.name, len(data))
    return 0


if __name__ == "__main__":
    sys.exit(main())
