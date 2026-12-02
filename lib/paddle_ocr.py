#!/usr/bin/env python3
"""PaddleOCR PP-OCRv6 (ONNX Runtime, CPU) 桥接脚本。

给 DSH 本地视觉工具的 `mode=ocr` 用：比 Qwen3-VL-4B 更准更快的纯 OCR 通道，
而且完全走 CPU，不占显存。

用法：python paddle_ocr.py <图片路径> [--json] [--precise]

档位（2026-12-01 实测，医院照片 / 腾讯云截图）：
  默认   det=small rec=small 长边2000  → 1.3s / 2.0s，快，英文档最稳
  precise det=small rec=medium 长边3500 → 2.1s / 5.9s，中文字更准
                                          （「民中e」→「医学中心」、「白动」→「自动」）
检测用 small 就够了：medium 做检测只慢 2-3 倍、精度没提升，还会把
「特种车辆除外」读成「特冲种车辆除务」。
"""
import json
import sys
import time

def build_engine(precise: bool):
    from rapidocr import RapidOCR
    from rapidocr.utils.typings import OCRVersion, ModelType

    v6 = OCRVersion.PPOCRV6
    rec_tier = ModelType.MEDIUM if precise else ModelType.SMALL
    max_side = 3500 if precise else 2000
    return RapidOCR(params={
        "Det.ocr_version": v6, "Det.model_type": ModelType.SMALL,
        "Rec.ocr_version": v6, "Rec.model_type": rec_tier,
        "Global.max_side_len": max_side,
    })

def main() -> int:
    args = [a for a in sys.argv[1:]]
    as_json = "--json" in args
    precise = "--precise" in args
    paths = [a for a in args if not a.startswith("--")]
    if not paths:
        print(json.dumps({"ok": False, "error": "缺少图片路径"}, ensure_ascii=False))
        return 2

    img = paths[0]

    try:
        engine = build_engine(precise)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"引擎初始化失败: {exc}"}, ensure_ascii=False))
        return 3

    t0 = time.time()
    try:
        result = engine(img)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"识别失败: {exc}"}, ensure_ascii=False))
        return 4
    elapsed = time.time() - t0

    txts = list(result.txts or [])
    scores = list(result.scores or [])

    lines = []
    for i, text in enumerate(txts):
        if not text:
            continue
        score = float(scores[i]) if i < len(scores) else 0.0
        lines.append({"text": text, "score": round(score, 3)})

    payload = {
        "ok": True,
        "engine": "PP-OCRv6_small" if not precise else "PP-OCRv6 det=small/rec=medium",
        "precise": precise,
        "elapsed": round(elapsed, 3),
        "count": len(lines),
        "lines": lines,
    }

    if as_json:
        print(json.dumps(payload, ensure_ascii=False))
    else:
        for item in lines:
            print(item["text"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
