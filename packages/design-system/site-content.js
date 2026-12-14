// Keep the composition study and the personal site on the same source material.
export const content = document.createElement("template");
content.innerHTML = `
<article class="sh-index" data-page="home">
  <div class="folio" aria-hidden="true"><b>SH / 01</b> Personal index</div>
  <div class="sh-intro">
    <div>
      <h2>Hi, I’m Sam<span>.</span></h2>
      <p>I’m a software developer. I build tools for finding projects, setting up development environments and working with APIs.</p>
    </div>
    <svg viewBox="0 0 800 450" role="img" aria-label="Halftone mountain range beneath a coral sun"></svg>
  </div>
  <div class="sh-directory">
    <h3>Small projects</h3>
    <div>
      <a href="https://github.com/samjwillis97/f"><b>f</b><span>A project finder for the shell.</span></a>
      <a href="https://github.com/samjwillis97/sandman"><b>Sandman</b><span>A Nix sandbox for coding agents.</span></a>
      <a href="#navigation/site/projects/httpcraft-mcp" data-source="https://github.com/samjwillis97/httpcraft-mcp"><b>HttpCraft MCP</b><span>Test HTTP APIs from an MCP client.</span></a>
    </div>
  </div>
  <div class="sh-directory">
    <h3>Résumé</h3>
    <div>
      <details><summary><span>Systems &amp; infrastructure</span><small>2026</small></summary>
        <p>I manage Linux and macOS systems, development templates and Cloudflare infrastructure in <a href="https://github.com/samjwillis97/nix-config">one Nix repository</a> using Home Manager, Terranix and OpenTofu.</p>
      </details>
      <details><summary><span>Developer environments</span><small>2024–25</small></summary>
        <p>I packaged my standard <a href="https://github.com/samjwillis97/envs">development environments</a> with Nix so I could reuse the same tools across projects.</p>
      </details>
      <details><summary><span>Australian electricity market dashboard</span><small>2021–22</small></summary>
        <p>I built a <a href="https://github.com/samjwillis97/NemWebScraper">Python data collector</a>, a <a href="https://github.com/samjwillis97/NemWebGoAPi">Go API</a> and a <a href="https://github.com/samjwillis97/nemwebdash">Svelte dashboard</a> for exploring electricity market data.</p>
      </details>
    </div>
  </div>
</article>
<article class="sh-reading" data-page="article" hidden>
  <div class="folio" aria-hidden="true"><b>SH / 02</b> Print studies</div>
  <small>Sam / Field notes &nbsp; 01</small>
  <h2>How to print a mountain<span>.</span></h2>
  <p>Look at the valley below the sun. The hillside falls into shadow, but the printer has only one shade of ink.</p>
  <figure>
    <svg viewBox="0 0 800 450" role="img" aria-label="Mountain relief with directional shading"></svg>
    <figcaption>Fig. 01 / Mountain relief</figcaption>
    <button class="sh-button" id="relight">Light from left</button>
  </figure>
  <h3>Counting gaps</h3>
  <p>Imagine a square of sixteen spaces. Fill four with ink and leave the other twelve blank. From a distance, your eye blends the dots and gaps into a single tone. Fill eight instead and the tone moves halfway from paper to ink.</p>
  <h3>Giving the valley depth</h3>
  <p>Here the dots grow wider on slopes facing away from the sun. <span class="light-prompt">Switch the light to the other side. </span>The ridge stays put, but the valley changes shape to your eye.</p>
  <pre><code>const radius = Math.sqrt(coverage) * maxRadius;</code></pre>
  <p>Why the square root? Doubling a dot’s radius quadruples its area. To double the ink on the page, multiply the radius by about 1.41.</p>
</article>`;
