"""Looks for real-looking keys and tokens in every file git tracks. Exit 1 if any are found.
Known fake keys used by the tests are listed in ALLOWED (by file), so a new one anywhere else still fails.
usage: python3 scripts/secret_scan.py"""
import re, subprocess, sys

PATTERNS = {
    "OpenRouter key": r"sk-or-v1-[0-9a-f]{20,}",
    "Anthropic key": r"sk-ant-[A-Za-z0-9_-]{20,}",
    "OpenAI-style key": r"\bsk-(?:proj-)?[A-Za-z0-9]{32,}",
    "GitHub token": r"\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}",
    "AWS key": r"\bAKIA[0-9A-Z]{16}\b",
    "Google key": r"\bAIza[0-9A-Za-z_-]{35}\b",
    "NVIDIA key": r"\bnvapi-[A-Za-z0-9_-]{30,}",
    "Hugging Face token": r"\bhf_[A-Za-z0-9]{30,}",
    "Slack token": r"\bxox[abprs]-[A-Za-z0-9-]{10,}",
    "Tailscale key": r"\btskey-[A-Za-z0-9-]{20,}",
    "Groq key": r"\bgsk_[A-Za-z0-9]{40,}",
    "Stripe live key": r"\b(?:sk|rk)_live_[A-Za-z0-9]{20,}",
    "private key": r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
}
# file -> fake values that file is allowed to contain (test fixtures, documentation examples)
ALLOWED = {
    # the crash reporter's anonymizer tests: made-up values (AWS's own published example key among them)
    "tests/unit/reporter.test.js": {
        'AKIAIOSFODNN7EXAMPLE',
        'ghp_ABCDEFghijklmnopqrstuvwxyz0123456789AB',
        'ghp_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
        'sk-abcdefghijklmnopqrstuvwxyz1234567890abcd',
        'sk-proj-abcdefghijklmnopqrstuvwxyz12345678',
        'xoxb-fake-test-token-placeholder',
    },
}

# this file holds the same list, so it may contain them too
ALLOWED["scripts/secret_scan.py"] = ALLOWED["tests/unit/reporter.test.js"]

files = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout.split("\n")
bad = []
for f in filter(None, files):
    if f.startswith("node_modules/") or f.endswith((".png", ".jpg", ".ico", ".woff", ".woff2", ".zip", ".gz")):
        continue
    try:
        text = open(f, errors="ignore").read()
    except (OSError, IsADirectoryError):
        continue
    for name, pat in PATTERNS.items():
        for m in re.finditer(pat, text):
            if m.group(0) in ALLOWED.get(f, ()):
                continue
            line = text.count("\n", 0, m.start()) + 1
            bad.append(f"{f}:{line}: looks like a {name} ({m.group(0)[:6]}..., {len(m.group(0))} characters)")
print("\n".join(bad) if bad else "No keys or tokens found.")
sys.exit(1 if bad else 0)
