"""Measure fixture completion bodies with the published Gemma tokenizer, offline.

Run with python -I -B prototype/wire-tokens.py PATH_TO_ISOLATED_TOOL_FOLDER.
No model, provider account or network client is used. The folder holds the
unchanged tokenizer.json, wheel, and wheel installed under tokenizer-module/.
See https://huggingface.co/google/gemma-4-26B-A4B-it/blob/4d7ae4984b7db7de8f8457170b3f1a419ee76d52/tokenizer.json
and https://pypi.org/project/tokenizers/0.22.2/#files for the pinned inputs.
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

TOKENIZER_SHA = "cc8d3a0ce36466ccc1278bf987df5f71db1719b9ca6b4118264f45cb627bfe0f"
WHEEL_SHA = "c9ea31edff2968b44a88f97d784c2f16dc0729b8b143ed004699ebca91f05c48"
WHEEL_NAME = "tokenizers-0.22.2-cp39-abi3-win_amd64.whl"


def verified_tokenizer(root):
    wheel = root / WHEEL_NAME
    source = root / "tokenizer.json"
    module = root / "tokenizer-module"
    for path, expected in [(wheel, WHEEL_SHA), (source, TOKENIZER_SHA)]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError("Unexpected tokenizer dependency digest")
    with ZipFile(wheel) as package:
        files = {name for name in package.namelist() if name.startswith("tokenizers/") and not name.endswith("/")}
        installed = {(p.relative_to(module)).as_posix() for p in (module / "tokenizers").rglob("*") if p.is_file()}
        if installed != files or any((module / name).read_bytes() != package.read(name) for name in files):
            raise ValueError("Use an isolated, unmodified wheel installation with --no-compile")
    sys.path.append(str(module))
    from tokenizers import Tokenizer, __file__ as loaded
    if Path(loaded).resolve() != (module / "tokenizers" / "__init__.py").resolve():
        raise ValueError("Expected only the isolated tokenizer module on the Python search path")
    return Tokenizer.from_file(str(source))


def main():
    if len(sys.argv) != 2 or not sys.flags.isolated or not sys.dont_write_bytecode:
        raise ValueError("Use python -I -B prototype/wire-tokens.py PATH_TO_ISOLATED_TOOL_FOLDER")
    tokenizer = verified_tokenizer(Path(sys.argv[1]).resolve())
    synthetic = subprocess.run(
        ["node", "prototype/wire-capacity.mjs", "--token-input"],
        cwd=Path(__file__).resolve().parents[1], check=True, capture_output=True, timeout=30
    )
    panels = json.loads(synthetic.stdout)
    tokens = {key: len(tokenizer.encode(value, add_special_tokens=False).ids) for key, value in panels.items()}
    limit = 4096
    peak = max(n for k, n in tokens.items() if k not in ("guide", "schema") and not k.endswith(" old"))
    print(json.dumps({
        "tokenizerSHA256": TOKENIZER_SHA,
        "wheelSHA256": WHEEL_SHA,
        "method": "Exact local encoding of compact JSON fixtures, no chat template, image, reasoning or provider framing.",
        "completionLimit": limit,
        "maxCurrentBodyTokens": peak,
        "remainingAtPeak": limit - peak,
        "bodyTokens": tokens
    }, indent=2))
    if peak > limit:
        raise ValueError("At least one current synthetic response exceeds the application completion budget")


if __name__ == "__main__":
    main()
