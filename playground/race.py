"""Runs FastBrowse's page memory, unchanged, for the playground. One JSON job per line in, progress lines out.
Each race gets a new browser session and an empty memory, so the first visit really is a first visit."""
import json
import shutil
import sys
import tempfile
import time

sys.path.insert(0, sys.argv[1])
import page_memory as pm  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

job = {}


def tell(**k):
    sys.stdout.write(json.dumps({"id": job.get("id"), **k}) + "\n")
    sys.stdout.flush()


class Tab(pm.Browser):
    """FastBrowse's own page opener, on a page we made."""
    def __init__(self, page):
        self.engine, self._close, self.page = "chromium", None, page

    def open(self, url, view=False):
        tell(step="opening")
        p = super().open(url, view)
        tell(step="checking", ready=p["ready_s"], chars=len(p["text"]))
        return p


real_chat = pm.chat


def chat(messages, max_tokens):
    tell(step="reading")
    return real_chat(messages, max_tokens)


pm.chat = chat
with sync_playwright() as pw:
    # Ordinary Chromium that says what it is: real websites get no disguise from us.
    browser = pw.chromium.launch(headless=True, chromium_sandbox=True)
    tell(step="ready")
    for line in sys.stdin:
        job = json.loads(line)
        folder, ctx = tempfile.mkdtemp(prefix="race-"), None
        try:
            ctx = browser.new_context(viewport={"width": 1280, "height": 800}, accept_downloads=False, service_workers="block")
            rd = pm.Reader(Tab(ctx.new_page()), pm.Store(folder))
            for lane in (0, 1):
                t0 = time.time()
                a = rd.ask(job["url"], job["question"])
                tell(step="done", lane=lane, total=round(time.time() - t0, 2), ready=a["ready_s"], how=a["how"],
                     answer=a["answer"][:300], error=a.get("error"))
                if a.get("error"):
                    break
            tell(step="end")
        except Exception as e:
            tell(step="end", error=f"{type(e).__name__}: {e}"[:200])
        finally:
            shutil.rmtree(folder, ignore_errors=True)
            if ctx:
                ctx.close()
        if not browser.is_connected():
            sys.exit(3)
