"""Exercise the public CSS contract in Chromium. Requires agent-browser on PATH."""

import json
import subprocess
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SESSION = "plotter-contract"


class StaticFiles(SimpleHTTPRequestHandler):
    # Serve the working manual and the independent, extracted kit.
    def log_message(self, *args):
        pass


def browser(*args):
    return subprocess.check_output(["agent-browser", "--session", SESSION, *args], text=True)


def check_page(url, script):
    browser("open", url)
    errors = json.loads(browser("eval", script))
    assert not errors, errors


def test_manual(origin):
    # Exercise all documented roles, contrast pairs, density changes and narrow layouts.
    browser("set", "viewport", "320", "800")
    check_page(origin + "/#foundations", """(async()=>{
      const errors = [];
      const root = document.querySelector('#foundations');
      if (!root || root.hidden) { return ['Missing foundations reference']; }
      const {topics} = await import('./foundations/catalog.js');
      // Optional page styling must not turn app instructions into editorial prose.
      const page = document.createElement('div');
      page.className = 'sh-page';
      page.innerHTML = '<p class="sh-body">Choose a file.</p><small class="sh-data">12 px</small>';
      root.append(page);
      if (getComputedStyle(page.firstChild).fontSize!=='16px' ||
          getComputedStyle(page.lastChild).textTransform==='uppercase') { errors.push('Role precedence'); }
      page.remove();
      // Every public primitive or role must be discoverable in the manual.
      const known = new Set(Object.values(topics).flatMap(topic=>topic.entries.map(([name])=>`--sh-${name}`)));
      for (const sheet of document.styleSheets) {
        if (!/foundations\\/(typography|colours|geometry|motion|roles)\\.css/.test(sheet.href)) { continue; }
        for (const rule of sheet.cssRules) {
          for (const name of rule.style ?? []) {
            if (name.startsWith('--sh-') && !known.has(name)) { errors.push(`Undocumented ${name}`); }
          }
        }
      }
      for (const finish of ['light','dark']) {
        if (document.body.dataset.finish !== finish) { document.querySelector('#finish').click(); }
        for (const [key,topic] of Object.entries(topics)) {
          root.querySelector(`[data-topic="${key}"]`).click();
          for (const density of ['regular','compact']) {
            root.querySelector(`[value="${density}"]`).click();
            await new Promise(requestAnimationFrame);
            const rows = root.querySelectorAll('[data-token]');
            if (!rows.length || rows.length !== topic.entries.length) { errors.push(key); }
            for (const row of rows) {
              const name = row.dataset.token;
              const css = getComputedStyle(root).getPropertyValue(name).trim();
              if (!css || row.querySelector('code').textContent!==css) { errors.push(name); }
              if (name.startsWith('--sh-type-') && !CSS.supports('font',css)) { errors.push(name+' invalid font'); }
              if (row.querySelector('[data-contrast="fail"]')) { errors.push(name+' contrast'); }
            }
            if (document.documentElement.scrollWidth>innerWidth) { errors.push(key+' overflow'); }
          }
        }
      }
      return errors;
    })()""")


def test_kit(origin):
    # Verify semantic overrides reach real controls and that local scopes don't leak.
    check_page(origin + "/starter.html", """(()=>{
      const errors = [];
      const host = document.querySelector('sh-plate-studio');
      const key = host.querySelector('button');
      const style = getComputedStyle(key);
      const light = style.backgroundColor;
      if (style.fontSize!=='16px') { errors.push('Control typography'); }
      host.dataset.finish = 'dark';
      if (light===style.backgroundColor) { errors.push('Finish did not reach key'); }
      host.style.setProperty('--sh-action','rgb(13, 64, 77)');
      if (style.backgroundColor!=='rgb(13, 64, 77)') { errors.push('Action override ignored'); }
      host.dataset.density = 'compact';
      if (key.offsetHeight<44) { errors.push('Compact key too small'); }
      const toggle = host.querySelector('.sh-switch');
      toggle.dataset.density = 'regular';
      if (getComputedStyle(toggle).getPropertyValue('--sh-space-group')!==
          getComputedStyle(document.body).getPropertyValue('--sh-space-group')) { errors.push('Regular reset'); }
      if (getComputedStyle(document.body).getPropertyValue('--sh-space-group').trim()===
          getComputedStyle(host).getPropertyValue('--sh-space-group').trim()) { errors.push('Density'); }
      host.dataset.relief = 'flat';
      if (style.boxShadow!=='none') { errors.push('Flat relief'); }
      return errors;
    })()""")


def serve(directory, check):
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(StaticFiles, directory=directory)) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            check(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()


if __name__ == "__main__":
    try:
        serve(ROOT, test_manual)
        with TemporaryDirectory() as kit, ZipFile(ROOT / "design-system-kit.zip") as archive:
            archive.extractall(kit)
            serve(kit, test_kit)
    finally:
        browser("close")
