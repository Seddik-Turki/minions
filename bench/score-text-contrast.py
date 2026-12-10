"""Render a text contrast fixture or score its recorded binary classifications."""
import hashlib
import json
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
samples = [
    ("A", "#777777", "#ffffff"), ("B", "#ffffff", "#111111"),
    ("C", "#888888", "#222222"), ("D", "#767676", "#ffffff"),
    ("E", "#bdbdbd", "#ffffff"), ("F", "#747474", "#ffffff"),
    ("G", "#808080", "#202020"), ("H", "#ffffff", "#0072bd"),
    ("I", "#797979", "#ffffff"), ("J", "#eeeeee", "#bbbbbb"),
    ("K", "#ffffff", "#2d5636"), ("L", "#797979", "#101010"),
]
image_path = root / "fixtures/text-contrast.png"

def luminance(color):
    channels = [int(color[i:i+2], 16)/255 for i in (1,3,5)]
    linear = [c/12.92 if c <= 0.04045 else ((c+0.055)/1.055)**2.4 for c in channels]
    return sum(a*b for a,b in zip(linear, (0.2126,0.7152,0.0722)))

def ratio(fg, bg):
    low, high = sorted((luminance(fg), luminance(bg)))
    return (high+0.05)/(low+0.05)

if "--render" in sys.argv:
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (440, len(samples)*37), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=16)
    for i, (label, fg, bg) in enumerate(samples):
        top = i*37
        draw.text((12, top+8), label, fill="black", font=font)
        draw.rectangle((48,top,439,top+36),fill=bg)
        draw.text((64,top+8),"Delivery status updated",fill=fg,font=font)
    image.save(image_path)
elif "--colors" in sys.argv:
    print(json.dumps(samples))
else:
    receipt = json.loads((root/"receipts/text-contrast.json").read_text())
    assert receipt["imageSha256"] == hashlib.sha256(image_path.read_bytes()).hexdigest()
    assert receipt["colors"] == [list(row) for row in samples]
    for trial in receipt["trials"]:
        rows = json.loads(trial["answer"].removeprefix("```json").removesuffix("```").strip())
        picks = dict(rows)
        assert len(rows) == len(picks) == len(samples)
        assert set(picks) == {r[0] for r in samples} and set(picks.values()) <= {"pass","fail"}
        false_pass, false_fail = [], []
        for label, fg, bg in samples:
            passes = ratio(fg,bg) >= 4.5
            if picks[label] == "pass" and not passes:
                false_pass.append(label)
            if picks[label] == "fail" and passes:
                false_fail.append(label)
        print(json.dumps(dict(arm=trial["arm"],correct=len(samples)-len(false_pass)-len(false_fail),
                              falsePass=false_pass,falseFail=false_fail)))
